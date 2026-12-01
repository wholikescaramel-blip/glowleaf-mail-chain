import { describe, expect, it } from "vitest";
import { runCampaign, type Classify } from "../lib/campaign";
import { UNCLEAR, type ClassifierResult } from "../lib/classify/schema";
import { isR9Request, verifyClassification } from "../lib/classify/verify";
import { transition } from "../lib/machine/transition";
import { newInvitationCore } from "../lib/machine/types";
import { rosterFromJson } from "../lib/roster/parse";
import { validateRoster } from "../lib/roster/validate";
import { DEFAULT_TIMING } from "../lib/timing";

const label = (p: Partial<ClassifierResult>): ClassifierResult => ({ ...UNCLEAR, confidence: 0.95, ...p });
const roster = (std: number, max: number) => {
  const v = validateRoster(rosterFromJson({
    creators: [{ ID: "C1", Name: "Asha", Email: "asha@example.com", "Standard Fee": std, "Max Fee": max }],
    invitations: [{ "Invite ID": "INV-001", Creator: "C1", "Manager Email": "m@example.com" }],
  }));
  if (!v.ok) throw new Error("fixture");
  return v.invitations;
};
/** Replays recorded classifier labels (what Gemini returned in the live run) through the real pipeline. */
const run = (std: number, max: number, texts: string[], labels: ClassifierResult[], policy?: "escalate" | "decline") => {
  let i = 0;
  const classify: Classify = async () => labels[i++];
  return runCampaign({
    invitations: roster(std, max), classify, timing: DEFAULT_TIMING, exclusivityPolicy: policy,
    replies: texts.map((text) => ({ inviteId: "INV-001", text })),
  });
};
const creatorMail = (out: Awaited<ReturnType<typeof run>>) => out.emails.filter((e) => e.to === "asha@example.com");

describe("a fee ask above max is NEVER an escalation (R3)", () => {
  it("asking 20k when max is 14k: counter once at max, then a polite no", async () => {
    const ask = label({ intent: "counter", requested_fee: 20000 });
    const out = await run(10000, 14000, ["I want 20000", "no, 20000 or nothing"], [ask, ask]);
    expect(out.invitations[0].state).toBe("DECLINED");
    expect(out.emails.some((e) => e.subject.startsWith("ESCALATION"))).toBe(false);
    expect(creatorMail(out).map((e) => e.subject)).toEqual([
      "[INV-001] Collaboration with Glowleaf", "[INV-001] Our best offer", "[INV-001] Thank you",
    ]);
    expect(creatorMail(out)[1].body).toContain("₹14,000");
  });

  it("asking 18k when max is 15k, then accepting the counter: CONFIRMED at max", async () => {
    const out = await run(12000, 15000, ["fee could be raised to 18000", "Yes this works for me"],
      [label({ intent: "counter", requested_fee: 18000 }), label({ intent: "accept" })]);
    expect(out.invitations[0]).toMatchObject({ state: "CONFIRMED", agreedFee: 15000 });
  });
});

describe("only R8/R9 asks escalate: the live-run INV-007 reply", () => {
  const text = "Hi, Fee is below par I charge atleast 20K for 1 reel and you are also expecting me to upload stores, My way of making reels would be different, cant just follow your campaign will need freedom for creativity";
  it("'freedom for creativity' is not an out-of-brief ask, so the fee rule runs: counter at max", async () => {
    const raw = label({ intent: "counter", requested_fee: 20000, other_requests: ["freedom for creativity"] });
    expect(verifyClassification(raw, text).other_requests).toEqual([]);
    const out = await run(8000, 11000, [text], [raw]);
    expect(out.invitations[0].state).not.toBe("ESCALATED");
    expect(out.emails.some((e) => e.subject.startsWith("ESCALATION"))).toBe(false);
    expect(creatorMail(out).some((e) => e.subject.endsWith("Our best offer") && e.body.includes("₹11,000"))).toBe(true);
  });

  it("which asks count as R9", () => {
    for (const yes of ["1 more story", "two extra reels", "extend deadline by one day", "push the deadline to January", "swap the product", "a different product instead"]) {
      expect(isR9Request(yes), yes).toBe(true);
    }
    for (const no of ["freedom for creativity", "sample templates of previous works", "can you share past work", "I love the product", "this is below my fee", "more details please"]) {
      expect(isR9Request(no), no).toBe(false);
    }
  });
});

describe("exclusivity (R8): the live-run INV-001 reply", () => {
  const text = "Can you share some sample templates of your previous works? ... amp up the fee to about 13.5K and in return I can add 1 more story. But I also wanted to ask about signing a contract of exclusivity ... Also can we extend the deadline by one day";
  const raw = label({ intent: "counter", requested_fee: 13500, asks_exclusivity: true, other_requests: ["sample templates of previous works", "1 more story", "extend deadline by one day"] });

  it("default policy follows R8: escalate, one neutral holding reply, no fee in it", async () => {
    const out = await run(10000, 14000, [text], [raw]);
    expect(out.invitations[0].state).toBe("ESCALATED");
    const v = verifyClassification(raw, text);
    expect(v.other_requests).toEqual(["1 more story", "extend deadline by one day"]); // sample request dropped
    expect(out.emails.filter((e) => e.subject === "ESCALATION [INV-001]")).toHaveLength(1);
    expect(creatorMail(out).map((e) => e.subject)).toEqual(["[INV-001] Collaboration with Glowleaf", "[INV-001] Re: your reply"]);
    expect(creatorMail(out)[1].body).not.toMatch(/\d{3,}/);
  });

  it("with EXCLUSIVITY_POLICY=decline it is a hard no: DECLINED, one polite no, no escalation", async () => {
    const out = await run(10000, 14000, [text], [raw], "decline");
    expect(out.invitations[0].state).toBe("DECLINED");
    expect(out.emails.some((e) => e.subject.startsWith("ESCALATION"))).toBe(false);
    expect(creatorMail(out).map((e) => e.subject)).toEqual(["[INV-001] Collaboration with Glowleaf", "[INV-001] Thank you"]);
  });

  it("decline policy also covers ad reuse, but opt-out still wins and sends nothing", () => {
    const core = newInvitationCore({ id: "INV-001", standardFee: 10000, maxFee: 14000 });
    const ads = transition(core, { type: "REPLY", result: label({ asks_ad_reuse: true }), exclusivityPolicy: "decline" });
    expect(ads.next.state).toBe("DECLINED");
    const out = transition(core, { type: "REPLY", result: label({ asks_exclusivity: true, opt_out: true }), exclusivityPolicy: "decline" });
    expect(out.actions).toEqual([]);
    expect(out.next.doNotContact).toBe(true);
  });

  it("without exclusivity or other asks, nothing escalates", () => {
    const core = newInvitationCore({ id: "INV-001", standardFee: 10000, maxFee: 14000 });
    for (const result of [label({ intent: "counter", requested_fee: 25000 }), label({ intent: "accept" }), label({ intent: "unclear" })]) {
      expect(transition(core, { type: "REPLY", result }).next.state).not.toBe("ESCALATED");
    }
  });
});
