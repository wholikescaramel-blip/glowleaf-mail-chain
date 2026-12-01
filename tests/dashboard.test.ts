import { describe, expect, it } from "vitest";
import { fromDbResponse, reasonFor } from "../lib/dashboard";

const base = {
  id: "INV-001", creatorName: "Asha Rao", creatorEmail: "asha@example.com", state: "PENDING", agreedFee: null as number | null,
  standardFee: 10000, maxFee: 14000, offeredFee: 10000, counterUsed: false, clarifyUsed: false, reminderSent: false,
  doNotContact: false, hasReplied: false, inviteSent: true, escalationReason: null as string | null,
};
const reply = (verified: Record<string, unknown>) => [{ invitationId: "INV-001", type: "reply_classified", detail: { verified } }];

describe("one-line reasons", () => {
  it("confirmed: says how the deal was reached", () => {
    expect(reasonFor({ ...base, state: "CONFIRMED", agreedFee: 10000 }, [])).toBe("Accepted the standard fee of ₹10,000.");
    expect(reasonFor({ ...base, state: "CONFIRMED", agreedFee: 12000 }, [])).toBe("Asked for ₹12,000, within the approved maximum, and confirmed.");
    expect(reasonFor({ ...base, state: "CONFIRMED", agreedFee: 14000, counterUsed: true }, [])).toBe("Asked for more than our limit. We offered ₹14,000 and they accepted.");
  });

  it("declined: opt-out, not interested, over max, unclear, exclusivity ruled out by the brief", () => {
    expect(reasonFor({ ...base, state: "DECLINED", doNotContact: true }, [])).toMatch(/stop emailing/);
    expect(reasonFor({ ...base, state: "DECLINED" }, reply({ intent: "decline" }))).toBe("Said they're not interested.");
    expect(reasonFor({ ...base, state: "DECLINED", counterUsed: true }, reply({ intent: "counter" }))).toMatch(/Still wanted more than our best offer of ₹14,000/);
    expect(reasonFor({ ...base, state: "DECLINED", clarifyUsed: true }, reply({ intent: "unclear" }))).toMatch(/unclearly twice/);
    expect(reasonFor({ ...base, state: "DECLINED" }, reply({ asks_exclusivity: true }))).toMatch(/exclusivity, which this brief rules out/);
  });

  it("escalated: tells the manager what they must decide", () => {
    const r = reasonFor({ ...base, state: "ESCALATED", escalationReason: "Creator asks for exclusivity; asks: 1 more story; asks: extend deadline by one day" }, []);
    expect(r).toBe("Needs your decision: asks for exclusivity, 1 more story, extend deadline by one day.");
  });

  it("no response, and in progress", () => {
    expect(reasonFor({ ...base, state: "NO_RESPONSE", reminderSent: true }, [])).toBe("No reply, even after a reminder.");
    expect(reasonFor({ ...base, state: "NO_RESPONSE", hasReplied: true }, [])).toBe("Replied, but never confirmed a fee.");
    expect(reasonFor({ ...base }, [])).toBe("Invitation sent. Waiting for a reply.");
    expect(reasonFor({ ...base, reminderSent: true }, [])).toBe("Reminder sent. Waiting for a reply.");
    expect(reasonFor({ ...base, hasReplied: true, counterUsed: true }, [])).toBe("We offered our best, ₹14,000. Waiting for a clear yes.");
    expect(reasonFor({ ...base, hasReplied: true, offeredFee: 12000 }, [])).toBe("Asked for ₹12,000. Waiting for their yes.");
    expect(reasonFor({ ...base, hasReplied: true, state: "CLARIFYING" }, [])).toMatch(/clarify/);
  });
});

describe("pipeline view", () => {
  it("builds a creator row with steps, group, fee and emails", () => {
    const view = fromDbResponse({
      run: { id: "r1", status: "RUNNING", createdAt: "2026-12-01T10:00:00Z", sourceFileName: "roster.csv" },
      invitations: [
        { ...base, state: "CONFIRMED", agreedFee: 12000, hasReplied: true, offeredFee: 12000 },
        { ...base, id: "INV-002", creatorName: "Ravi", state: "NO_RESPONSE", reminderSent: true },
        { ...base, id: "INV-003", creatorName: "Meera" },
      ],
      events: [],
      messages: [
        { invitationId: "INV-001", direction: "OUT", subject: "[INV-001] Collaboration with Glowleaf", body: "hi" },
        { invitationId: "INV-001", direction: "IN", subject: "Re: [INV-001]", body: "12k?" },
      ],
    });
    expect(view.title).toBe("roster.csv");
    const [a, b, c] = view.creators;
    expect(a).toMatchObject({ name: "Asha Rao", email: "asha@example.com", group: "CONFIRMED", fee: 12000, steps: [true, true, true, true] });
    expect(a.emails.map((e) => e.direction)).toEqual(["OUT", "IN"]);
    expect(b).toMatchObject({ group: "NO_RESPONSE", fee: null, steps: [true, false, false, true] });
    expect(c).toMatchObject({ group: "TALKING", steps: [true, false, false, false] });
    expect(view.summary).toBeNull();
  });

  it("shows the summary email once it was sent", () => {
    const view = fromDbResponse({
      run: { id: "r1", status: "COMPLETE" }, invitations: [], messages: [],
      events: [{ invitationId: null, type: "summary_sent", detail: { body: "INV-001 | CONFIRMED | 12000" } }],
    });
    expect(view.summary?.body).toBe("INV-001 | CONFIRMED | 12000");
  });
});
