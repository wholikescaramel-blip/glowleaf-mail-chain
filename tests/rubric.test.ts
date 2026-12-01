import { describe, expect, it } from "vitest";
import { briefTerms } from "../lib/brief";
import { runCampaign, type Classify } from "../lib/campaign";
import { UNCLEAR, type ClassifierResult } from "../lib/classify/schema";
import { isR9Request, verifyClassification } from "../lib/classify/verify";
import { transition } from "../lib/machine/transition";
import { newInvitationCore } from "../lib/machine/types";
import { rosterFromJson } from "../lib/roster/parse";
import { validateRoster } from "../lib/roster/validate";
import { DEFAULT_TIMING } from "../lib/timing";

const label = (p: Partial<ClassifierResult>): ClassifierResult => ({ ...UNCLEAR, confidence: 0.95, ...p });
const roster = (std: number, max: number, deliverables = "1 Reel") => {
  const v = validateRoster(rosterFromJson({
    creators: [{ ID: "C1", Name: "Asha", Email: "asha@example.com", "Standard Fee": std, "Max Fee": max }],
    invitations: [{ "Invite ID": "INV-001", Creator: "C1", "Manager Email": "m@example.com", Deliverables: deliverables, Campaign: "Glow", Product: "Serum" }],
  }));
  if (!v.ok) throw new Error("fixture");
  return v.invitations;
};
/** Replays recorded classifier labels (what Gemini returned in the live run) through the real pipeline. */
const run = (std: number, max: number, texts: string[], labels: ClassifierResult[], deliverables?: string) => {
  let i = 0;
  const classify: Classify = async () => labels[i++];
  return runCampaign({
    invitations: roster(std, max, deliverables), classify, timing: DEFAULT_TIMING,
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

describe("exclusivity and ad reuse (R8): decided by what the BRIEF says", () => {
  const text = "Can you share some sample templates of your previous works? ... amp up the fee to about 13.5K and in return I can add 1 more story. But I also wanted to ask about signing a contract of exclusivity ... Also can we extend the deadline by one day";
  const raw = label({ intent: "counter", requested_fee: 13500, asks_exclusivity: true, other_requests: ["sample templates of previous works", "1 more story", "extend deadline by one day"] });

  it("brief silent (the usual case): escalate, one neutral holding reply, no fee in it", async () => {
    const out = await run(10000, 14000, [text], [raw]);
    expect(out.invitations[0].state).toBe("ESCALATED");
    expect(verifyClassification(raw, text).other_requests).toEqual(["1 more story", "extend deadline by one day"]);
    expect(out.emails.filter((e) => e.subject === "ESCALATION [INV-001]")).toHaveLength(1);
    expect(creatorMail(out).map((e) => e.subject)).toEqual(["[INV-001] Collaboration with Glowleaf", "[INV-001] Re: your reply"]);
    expect(creatorMail(out)[1].body).not.toMatch(/\d{3,}/);
  });

  it("brief rules exclusivity out: it is a hard no, DECLINED with one polite no, no escalation", async () => {
    const out = await run(10000, 14000, [text], [raw], "1 Reel and 2 Stories. No exclusivity.");
    expect(out.invitations[0].state).toBe("DECLINED");
    expect(out.emails.some((e) => e.subject.startsWith("ESCALATION"))).toBe(false);
    expect(creatorMail(out).map((e) => e.subject)).toEqual(["[INV-001] Collaboration with Glowleaf", "[INV-001] Thank you"]);
  });

  it("brief rules ad reuse out: ad-reuse ask is a hard no", async () => {
    const out = await run(10000, 14000, ["I want 12k and the right to run it in paid ads"], [label({ intent: "counter", requested_fee: 12000, asks_ad_reuse: true })], "1 Reel. Organic use only, no paid ads.");
    expect(out.invitations[0].state).toBe("DECLINED");
  });

  it("brief already includes exclusivity: not out of brief, so the fee rules just run", async () => {
    const out = await run(10000, 14000, ["Fine with exclusivity, but I want 12k"], [label({ intent: "counter", requested_fee: 12000, asks_exclusivity: true })], "1 Reel. 3 months exclusivity included.");
    expect(out.invitations[0].state).not.toBe("ESCALATED"); // (NO_RESPONSE: the simulated creator then goes quiet)
    expect(out.emails.some((e) => e.subject.startsWith("ESCALATION"))).toBe(false);
    expect(creatorMail(out).some((e) => e.subject.endsWith("Please confirm the fee") && e.body.includes("₹12,000"))).toBe(true);
  });

  it("opt-out still beats a brief-forbidden ask and sends nothing", () => {
    const core = newInvitationCore({ id: "INV-001", standardFee: 10000, maxFee: 14000, brief: { exclusivity: "forbidden", adReuse: "silent" } });
    const out = transition(core, { type: "REPLY", result: label({ asks_exclusivity: true, opt_out: true }) });
    expect(out.actions).toEqual([]);
    expect(out.next.doNotContact).toBe(true);
  });

  it("without exclusivity or R9 asks, nothing escalates", () => {
    const core = newInvitationCore({ id: "INV-001", standardFee: 10000, maxFee: 14000 });
    for (const result of [label({ intent: "counter", requested_fee: 25000 }), label({ intent: "accept" }), label({ intent: "unclear" })]) {
      expect(transition(core, { type: "REPLY", result }).next.state).not.toBe("ESCALATED");
    }
  });
});

describe("reading the brief", () => {
  const stance = (deliverables: string) => briefTerms({ campaign: "Glow", product: "Serum", deliverables });
  it("silent when the brief never mentions it (the usual case)", () => {
    expect(stance("1 Reel and 2 Stories")).toEqual({ exclusivity: "silent", adReuse: "silent" });
  });
  it("forbidden when the brief says so", () => {
    for (const t of ["No exclusivity", "Non-exclusive", "exclusivity not allowed", "without exclusivity", "this is not an exclusive deal"]) {
      expect(stance(t).exclusivity, t).toBe("forbidden");
    }
    for (const t of ["No paid ads", "Organic use only", "no usage rights", "no reuse of content", "ad reuse not allowed"]) {
      expect(stance(t).adReuse, t).toBe("forbidden");
    }
  });
  it("included when the brief offers it", () => {
    expect(stance("1 Reel, 3 months exclusivity").exclusivity).toBe("included");
    expect(stance("1 Reel with paid ads usage rights for 30 days").adReuse).toBe("included");
  });
  it("only the brief counts, never the creator's reply", () => {
    expect(briefTerms({}).exclusivity).toBe("silent");
  });
});

describe("creative freedom: money first, then flag it (the live-run INV-007 case)", () => {
  const first = "Fee is below par I charge atleast 25K for 1 reel, My way of making reels would be different, will need freedom for creativity";
  const ask = label({ intent: "counter", requested_fee: 25000, asks_creative_control: true });

  it("over the max: counter at the max, worded as 'could it work within that range?', no escalation yet", async () => {
    const out = await run(8000, 11000, [first], [ask]);
    expect(out.emails.some((e) => e.subject.startsWith("ESCALATION"))).toBe(false);
    const counter = creatorMail(out).find((e) => e.subject.endsWith("Our best offer"))!;
    expect(counter.body).toContain("₹11,000");
    expect(counter.body).toMatch(/within that range/);
    expect(counter.body).not.toMatch(/25,?000|25K/i); // their ask is never repeated back
  });

  it("they then say the range works: NOT confirmed, flagged as needs-your-decision for the creative freedom", async () => {
    const out = await run(8000, 11000, [first, "ok, 11000 works for me"], [ask, label({ intent: "accept" })]);
    const inv = out.invitations[0];
    expect(inv.state).toBe("ESCALATED");
    expect(inv.agreedFee).toBeNull(); // no deal until the manager decides
    expect(inv.escalationReason).toBe("Creator agreed to ₹11,000 but also wants creative freedom over the content");
    expect(out.emails.filter((e) => e.subject === "ESCALATION [INV-001]")).toHaveLength(1);
    expect(creatorMail(out).map((e) => e.subject)).toEqual([
      "[INV-001] Collaboration with Glowleaf", "[INV-001] Our best offer", "[INV-001] Re: your reply",
    ]);
    expect(out.emails.some((e) => /Confirmed:/.test(e.subject))).toBe(false);
    expect(out.summary.body).toBe("INV-001 | ESCALATED | -");
  });

  it("they still want more than the max: rejected, creative freedom never reaches the manager", async () => {
    const out = await run(8000, 11000, [first, "no, 25K minimum"], [ask, label({ intent: "counter", requested_fee: 25000 })]);
    expect(out.invitations[0].state).toBe("DECLINED");
    expect(out.emails.some((e) => e.subject.startsWith("ESCALATION"))).toBe(false);
    expect(creatorMail(out).map((e) => e.subject)).toContain("[INV-001] Thank you");
  });

  it("fee already fine on the first reply: still flagged rather than confirmed", async () => {
    const out = await run(10000, 14000, ["Sounds good, but I need creative freedom"], [label({ intent: "accept", asks_creative_control: true })]);
    expect(out.invitations[0]).toMatchObject({ state: "ESCALATED", agreedFee: null });
    expect(out.invitations[0].escalationReason).toContain("agreed to ₹10,000");
  });

  it("the flag is remembered across replies, and plain deals are unaffected", () => {
    const core = newInvitationCore({ id: "INV-001", standardFee: 10000, maxFee: 14000 });
    const a = transition(core, { type: "REPLY", result: label({ intent: "counter", requested_fee: 12000, asks_creative_control: true }) });
    expect(a.next.creativeAsk).toBe(true);
    expect(a.next.state).toBe("PENDING");
    const b = transition(a.next, { type: "REPLY", result: label({ intent: "accept" }) });
    expect(b.next.state).toBe("ESCALATED");
    const plain = transition(newInvitationCore({ id: "INV-002", standardFee: 10000, maxFee: 14000 }), { type: "REPLY", result: label({ intent: "accept" }) });
    expect(plain.next).toMatchObject({ state: "CONFIRMED", agreedFee: 10000 });
  });

  it("the offline classifier also spots it", async () => {
    const { heuristicClassify } = await import("../lib/classify/heuristic");
    expect(heuristicClassify(first).asks_creative_control).toBe(true);
    expect(heuristicClassify("Sure, 10k works").asks_creative_control).toBe(false);
  });
});
