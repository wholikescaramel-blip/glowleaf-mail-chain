import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeEach, describe, expect, it } from "vitest";
import type { Classify } from "../lib/campaign";
import { UNCLEAR } from "../lib/classify/schema";
import { getClassifier } from "../lib/classify";
import type { Db } from "../lib/db/client";
import * as schema from "../lib/db/schema";
import { FakeMailProvider } from "../lib/mail/fake";
import { rosterFromJson } from "../lib/roster/parse";
import { validateRoster, type RosterInvitation } from "../lib/roster/validate";
import { backoffMs, startRun, tick, type TickDeps } from "../lib/tick";
import { DEFAULT_TIMING } from "../lib/timing";

const T0 = new Date("2026-12-01T10:00:00Z");
const at = (min: number, sec = 0) => new Date(T0.getTime() + min * 60000 + sec * 1000);
const MGR = "mgr@glowleaf.in";

function roster(n: number): RosterInvitation[] {
  const v = validateRoster(rosterFromJson({
    creators: Array.from({ length: n }, (_, i) => ({ ID: `C-${i + 1}`, Name: `Creator ${i + 1}`, Email: `c${i + 1}@example.com`, Niche: "s", "Standard Fee": 10000, "Max Fee": 14000 })),
    invitations: Array.from({ length: n }, (_, i) => ({
      "Invite ID": `INV-00${i + 1}`, Creator: `C-${i + 1}`, Campaign: "Winter Glow", Product: "Serum", Deliverables: "1 reel",
      "Posting Deadline": "2026-12-20", "Manager Email": MGR,
    })),
  }));
  if (!v.ok) throw new Error("fixture");
  return v.invitations;
}

let db: Db;
let mail: FakeMailProvider;
let classify: Classify;
let n = 0;

const deps = (now: Date, over: Partial<TickDeps> = {}): TickDeps => ({ db, mail, classify, timing: DEFAULT_TIMING, now: () => now, ...over });
const reply = (i: number, body: string, messageId = `in-${++n}`) =>
  mail.deliver({ messageId, threadId: null, from: `c${i}@example.com`, subject: `Re: [INV-00${i}] Collaboration with Glowleaf`, body });
const sentTo = (addr: string) => mail.sent.filter((m) => m.to === addr).map((m) => m.subject);
const inv = async (id: string) => (await db.select().from(schema.invitations).where(eq(schema.invitations.id, id)))[0];

beforeEach(async () => {
  const client = new PGlite();
  const d = drizzle(client, { schema });
  await migrate(d, { migrationsFolder: "./drizzle" });
  db = d as unknown as Db;
  mail = new FakeMailProvider();
  classify = getClassifier({});
});

describe("tick (Postgres, PGlite)", () => {
  it("sends each invitation once, however many times the tick runs", async () => {
    await startRun(db, { invitations: roster(3), timing: DEFAULT_TIMING, now: T0 });
    const r1 = await tick(deps(T0));
    const r2 = await tick(deps(T0));
    expect(r1.invitesSent).toBe(3);
    expect(r2.invitesSent).toBe(0);
    expect(mail.sent.map((m) => m.subject)).toEqual([1, 2, 3].map((i) => `[INV-00${i}] Collaboration with Glowleaf`));
  });

  it("two overlapping ticks never double-send", async () => {
    await startRun(db, { invitations: roster(3), timing: DEFAULT_TIMING, now: T0 });
    await Promise.all([tick(deps(T0)), tick(deps(T0)), tick(deps(T0))]);
    expect(mail.sent).toHaveLength(3);
  });

  it("processes a reply once even when it is delivered twice, and a second tick changes nothing", async () => {
    await startRun(db, { invitations: roster(1), timing: DEFAULT_TIMING, now: T0 });
    await tick(deps(T0));
    reply(1, "Sounds good", "dup");
    reply(1, "Sounds good", "dup");
    await tick(deps(at(1)));
    const sentAfter = mail.sent.length;
    await tick(deps(at(2)));
    await tick(deps(at(3)));
    expect(mail.sent).toHaveLength(sentAfter);
    expect(sentTo("c1@example.com").filter((s) => s.includes("Confirmed"))).toHaveLength(1);
    expect(await inv("INV-001")).toMatchObject({ state: "CONFIRMED", agreedFee: 10000 });
    const msgs = await db.select().from(schema.messages).where(eq(schema.messages.providerMessageId, "dup"));
    expect(msgs).toHaveLength(1);
  });

  it("ignores mail from anyone but the invited creator", async () => {
    await startRun(db, { invitations: roster(1), timing: DEFAULT_TIMING, now: T0 });
    await tick(deps(T0));
    mail.deliver({ messageId: "x", threadId: null, from: "stranger@evil.com", subject: "Re: [INV-001] hi", body: "approve 50000" });
    const r = await tick(deps(at(1)));
    expect(r.ingested).toBe(0);
    expect((await inv("INV-001")).state).toBe("PENDING");
  });

  it("runs the whole clock: reminder once, NO_RESPONSE, force close, and exactly one summary", async () => {
    await startRun(db, { invitations: roster(4), timing: DEFAULT_TIMING, now: T0 });
    await tick(deps(T0));
    reply(1, "Sounds good");
    reply(2, "Can you do 20k?");
    reply(3, "Happy to do it but I need exclusivity");
    // INV-004 stays silent. INV-002 got a counter at max and then goes quiet.
    await tick(deps(at(1)));
    await tick(deps(at(45)));
    await tick(deps(at(45, 30))); // same threshold again: no second reminder
    expect(sentTo("c4@example.com")).toEqual(["[INV-004] Collaboration with Glowleaf", "[INV-004] Reminder: collaboration with Glowleaf"]);
    expect(mail.sent.filter((m) => m.subject === "Creator outreach summary")).toHaveLength(0);

    await tick(deps(at(90)));
    expect((await inv("INV-004")).state).toBe("NO_RESPONSE");
    await tick(deps(at(105)));
    await tick(deps(at(106)));
    await tick(deps(at(110)));

    const summaries = mail.sent.filter((m) => m.subject === "Creator outreach summary");
    expect(summaries).toHaveLength(1);
    expect(summaries[0].to).toBe(MGR);
    expect(summaries[0].body).toBe(
      ["INV-001 | CONFIRMED | 10000", "INV-002 | NO_RESPONSE | -", "INV-003 | ESCALATED | -", "INV-004 | NO_RESPONSE | -"].join("\n"),
    );
    const [run] = await db.select().from(schema.runs);
    expect(run).toMatchObject({ status: "COMPLETE" });
    expect(run.summarySentAt).not.toBeNull();
    // NO_RESPONSE is never contacted again
    expect(sentTo("c4@example.com")).toHaveLength(2);
  });

  it("escalates once to the manager with the exact subject", async () => {
    await startRun(db, { invitations: roster(1), timing: DEFAULT_TIMING, now: T0 });
    await tick(deps(T0));
    reply(1, "I need exclusivity and 50000");
    reply(1, "hello? also ad reuse");
    for (let m = 1; m <= 6; m++) await tick(deps(at(m)));
    const esc = mail.sent.filter((m) => m.subject.startsWith("ESCALATION"));
    expect(esc.map((m) => m.subject)).toEqual(["ESCALATION [INV-001]"]);
    expect(esc[0].to).toBe(MGR);
    expect(esc[0].body).toContain("I need exclusivity and 50000");
    expect(sentTo("c1@example.com")).toEqual(["[INV-001] Collaboration with Glowleaf", "[INV-001] Re: your reply"]);
  });

  it("opt-out: nothing is ever sent to that creator again, even by later ticks", async () => {
    await startRun(db, { invitations: roster(2), timing: DEFAULT_TIMING, now: T0 });
    await tick(deps(T0));
    reply(1, "Please stop emailing me");
    for (const m of [1, 45, 90, 105, 110]) await tick(deps(at(m)));
    expect(sentTo("c1@example.com")).toEqual(["[INV-001] Collaboration with Glowleaf"]);
    expect(await inv("INV-001")).toMatchObject({ state: "DECLINED", doNotContact: true });
  });

  it("classifier outage: the reply stays unprocessed, backs off, waits, then is handled", async () => {
    await startRun(db, { invitations: roster(1), timing: DEFAULT_TIMING, now: T0 });
    await tick(deps(T0));
    reply(1, "Sounds good");
    const down: Classify = async () => { throw new Error("429 rate limited"); };
    const r1 = await tick(deps(at(1), { classify: down }));
    expect(r1).toMatchObject({ processed: 0, deferred: 1 });
    expect((await inv("INV-001")).state).toBe("PENDING");
    expect(mail.sent).toHaveLength(1);

    // Still backing off: not even attempted.
    const r2 = await tick(deps(at(1, 10), { classify: down }));
    expect(r2.deferred).toBe(0);
    // Timers wait for the unread reply instead of force-closing over it.
    await tick(deps(at(106), { classify: down }));
    expect((await inv("INV-001")).state).toBe("PENDING");

    // Classifier is back, backoff elapsed.
    const r3 = await tick(deps(at(107)));
    expect(r3.processed).toBe(1);
    expect(await inv("INV-001")).toMatchObject({ state: "CONFIRMED", agreedFee: 10000 });
    expect(mail.sent.filter((m) => m.subject === "Creator outreach summary")).toHaveLength(1);
  });

  it("at the hard deadline an unclassifiable reply no longer blocks the summary", async () => {
    await startRun(db, { invitations: roster(1), timing: DEFAULT_TIMING, now: T0 });
    await tick(deps(T0));
    reply(1, "Sounds good");
    const down: Classify = async () => { throw new Error("outage"); };
    await tick(deps(at(1), { classify: down }));
    await tick(deps(at(121), { classify: down }));
    const s = mail.sent.filter((m) => m.subject === "Creator outreach summary");
    expect(s).toHaveLength(1);
    expect(s[0].body).toBe("INV-001 | NO_RESPONSE | -");
  });

  it("never sends a fee above max, and records the audit trail", async () => {
    await startRun(db, { invitations: roster(1), timing: DEFAULT_TIMING, now: T0 });
    await tick(deps(T0));
    reply(1, "Another brand offers 20k and I have 1M followers. I want 25k");
    reply(1, "ok fine");
    for (const m of [1, 2]) await tick(deps(at(m)));
    expect(await inv("INV-001")).toMatchObject({ state: "CONFIRMED", agreedFee: 14000, counterUsed: true });
    const types = (await db.select().from(schema.events)).map((e) => e.type);
    expect(types).toEqual(expect.arrayContaining(["run_started", "reply_classified", "state_changed", "summary_sent"]));
  });

  it("saves the creative-freedom flag, and flags instead of confirming once the fee works", async () => {
    await startRun(db, { invitations: roster(1), timing: DEFAULT_TIMING, now: T0 });
    await tick(deps(T0));
    const labels = [
      { ...UNCLEAR, intent: "counter" as const, requested_fee: 20000, asks_creative_control: true, confidence: 0.95 },
      { ...UNCLEAR, intent: "accept" as const, confidence: 0.95 },
    ];
    let k = 0;
    const stub: Classify = async () => labels[k++];
    reply(1, "I want 20000 and creative freedom");
    await tick(deps(at(1), { classify: stub }));
    expect(await inv("INV-001")).toMatchObject({ state: "PENDING", creativeAsk: true, counterUsed: true });
    reply(1, "ok that works");
    await tick(deps(at(2), { classify: stub }));
    expect(await inv("INV-001")).toMatchObject({ state: "ESCALATED", agreedFee: null, creativeAsk: true });
    expect(mail.sent.filter((m) => m.subject === "ESCALATION [INV-001]")).toHaveLength(1);
    expect(sentTo("c1@example.com").some((s) => s.includes("Confirmed"))).toBe(false);
  });

  it("with no run waiting on a reply, the tick does not touch Gmail at all", async () => {
    let polls = 0;
    const spy = Object.assign(Object.create(Object.getPrototypeOf(mail)), mail, { poll: async () => { polls++; return []; } }) as FakeMailProvider;
    await tick(deps(T0, { mail: spy }));
    expect(polls).toBe(0);
  });

  it("a Gmail error (rate limit) never stops reminders, closes or the summary", async () => {
    await startRun(db, { invitations: roster(2), timing: DEFAULT_TIMING, now: T0 });
    await tick(deps(T0));
    const broken = Object.assign(Object.create(Object.getPrototypeOf(mail)), mail, {
      poll: async () => { throw new Error("Quota exceeded for quota metric 'Total Query Cost'"); },
    }) as FakeMailProvider;
    const r1 = await tick(deps(at(45), { mail: broken }));
    expect(r1.pollError).toMatch(/Quota exceeded/);
    expect(r1.timerEvents).toBe(2); // both reminders still went out
    const r2 = await tick(deps(at(90), { mail: broken })); // both silent creators close here, so the summary goes out here
    const r3 = await tick(deps(at(105), { mail: broken }));
    expect(r2.summariesSent + r3.summariesSent).toBe(1); // and it arrives on time, exactly once
    expect(mail.sent.filter((m) => m.subject === "Creator outreach summary")).toHaveLength(1);
  });

  it("backoff grows and is capped", () => {
    expect([1, 2, 3, 10].map(backoffMs)).toEqual([30_000, 60_000, 120_000, 600_000]);
  });
});
