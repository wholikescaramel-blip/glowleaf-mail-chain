import { describe, expect, it } from "vitest";
import { FakeMailProvider } from "../lib/mail/fake";
import { sendEmail } from "../lib/mail/send";
import { OutboundBlockedError, type GuardInvitation } from "../lib/outboundGuard";
import * as t from "../lib/templates";
import { renderCreatorTemplate } from "../lib/templates";

const inv = (over: Partial<GuardInvitation> = {}): GuardInvitation => ({
  id: "INV-004",
  maxFee: 14000,
  state: "PENDING",
  doNotContact: false,
  closingSent: false,
  escalationSent: false,
  creatorEmail: "asha@example.com",
  managerEmail: "mgr@glowleaf.in",
  ...over,
});
const slots = { invId: "INV-004", creatorName: "Asha", campaign: "Winter Glow", product: "Serum", deliverables: "1 reel", postingDeadline: "2026-12-20" };

async function attempt(i: GuardInvitation | null, kind: Parameters<typeof sendEmail>[0]["kind"], subject: string, body: string, to = "asha@example.com") {
  const provider = new FakeMailProvider();
  const events: string[] = [];
  try {
    await sendEmail({ provider, kind, invitation: i, to, subject, body, log: (type, d) => events.push(`${type}:${d.code ?? ""}`) });
    return { sent: provider.sent, blocked: null as string | null, events };
  } catch (e) {
    return { sent: provider.sent, blocked: e instanceof OutboundBlockedError ? e.code : "OTHER", events };
  }
}

describe("outbound guard inside sendEmail()", () => {
  it("lets a valid creator email through", async () => {
    const m = t.invite(slots, 10000);
    const r = await attempt(inv(), "invite", m.subject, m.body);
    expect(r.blocked).toBeNull();
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0].subject).toBe("[INV-004] Collaboration with Glowleaf");
  });

  it("blocks a fee above max_fee in any notation, and logs an event", async () => {
    for (const text of ["we can do ₹20,000", "we can do 20k", "we can do Rs 20000", "we can do 20000/-", "we can do 1.5 lakh"]) {
      const r = await attempt(inv(), "confirm_fee", "[INV-004] Please confirm the fee", text);
      expect(r.blocked, text).toBe("FEE_ABOVE_MAX");
      expect(r.sent).toHaveLength(0);
      expect(r.events).toEqual(["guard_blocked:FEE_ABOVE_MAX"]);
    }
  });

  it("allows a fee exactly at max_fee", async () => {
    const m = t.counterAtMax(slots, 14000);
    expect((await attempt(inv(), "counter_at_max", m.subject, m.body)).blocked).toBeNull();
  });

  it("blocks a do-not-contact creator (R12), whatever the email", async () => {
    const m = t.politeNo(slots);
    const r = await attempt(inv({ doNotContact: true, state: "DECLINED" }), "polite_no", m.subject, m.body);
    expect(r.blocked).toBe("DO_NOT_CONTACT");
    expect(r.sent).toHaveLength(0);
  });

  it("blocks a creator subject that does not start with the invite ID", async () => {
    expect((await attempt(inv(), "reminder", "Reminder: collaboration", "hi")).blocked).toBe("BAD_SUBJECT");
    expect((await attempt(inv(), "reminder", "Re: [INV-004] hello", "hi")).blocked).toBe("BAD_SUBJECT");
    expect((await attempt(inv(), "reminder", "[INV-005] hello", "hi")).blocked).toBe("BAD_SUBJECT");
  });

  it("blocks mail to anyone but the invited creator", async () => {
    expect((await attempt(inv(), "reminder", "[INV-004] hi", "hi", "someone@else.com")).blocked).toBe("WRONG_RECIPIENT");
  });

  it("terminal states: NO_RESPONSE may never be contacted; others get one closing message only", async () => {
    expect((await attempt(inv({ state: "NO_RESPONSE" }), "reminder", "[INV-004] hi", "hi")).blocked).toBe("TERMINAL_STATE");
    expect((await attempt(inv({ state: "CONFIRMED" }), "confirm_fee", "[INV-004] hi", "hi")).blocked).toBe("TERMINAL_STATE");
    const closing = t.dealConfirmed(slots, 12000);
    expect((await attempt(inv({ state: "CONFIRMED" }), "deal_confirmed", closing.subject, closing.body)).blocked).toBeNull();
    expect((await attempt(inv({ state: "CONFIRMED", closingSent: true }), "deal_confirmed", closing.subject, closing.body)).blocked).toBe("TERMINAL_STATE");
  });

  it("escalation: exact subject, manager only, once", async () => {
    const e = t.escalation({
      ...slots, creatorEmail: "asha@example.com", reason: "asks for exclusivity", creatorRequest: "I want exclusivity and 50000",
      thread: [{ direction: "OUT", text: "Fee: ₹10,000" }], feeOnTable: 10000, standardFee: 10000, maxFee: 14000,
    });
    expect(e.subject).toBe("ESCALATION [INV-004]");
    // The creator's over-max ask is quoted verbatim and must NOT trip the creator-facing fee rule.
    const ok = await attempt(inv({ state: "ESCALATED" }), "escalation", e.subject, e.body, "mgr@glowleaf.in");
    expect(ok.blocked).toBeNull();
    expect(e.body).toContain("I want exclusivity and 50000");
    expect((await attempt(inv(), "escalation", "ESCALATION INV-004", e.body, "mgr@glowleaf.in")).blocked).toBe("BAD_SUBJECT");
    expect((await attempt(inv(), "escalation", e.subject, e.body, "asha@example.com")).blocked).toBe("WRONG_RECIPIENT");
    expect((await attempt(inv({ escalationSent: true }), "escalation", e.subject, e.body, "mgr@glowleaf.in")).blocked).toBe("ESCALATION_ALREADY_SENT");
  });

  it("summary subject must be exact", async () => {
    expect((await attempt(null, "summary", "Creator outreach summary", "INV-001 | DECLINED | -", "mgr@glowleaf.in")).blocked).toBeNull();
    expect((await attempt(null, "summary", "Summary", "x", "mgr@glowleaf.in")).blocked).toBe("BAD_SUBJECT");
  });

  it("every creator template renders a guard-clean email for a normal fee", async () => {
    for (const tpl of ["reminder", "clarify", "counter_at_max", "confirm_fee", "deal_confirmed", "polite_no", "holding"] as const) {
      const m = renderCreatorTemplate(tpl, slots, 12000);
      const kind = tpl;
      const state = tpl === "deal_confirmed" ? "CONFIRMED" : tpl === "polite_no" ? "DECLINED" : tpl === "holding" ? "ESCALATED" : "PENDING";
      const r = await attempt(inv({ state }), kind, m.subject, m.body);
      expect(r.blocked, tpl).toBeNull();
      expect(m.subject.startsWith("[INV-004]"), tpl).toBe(true);
    }
  });

  it("the holding reply says nothing about agreement or refusal", () => {
    const m = renderCreatorTemplate("holding", slots, null);
    expect(m.body).not.toMatch(/agree|accept|confirm|decline|refus|cannot|can't|unable/i);
    expect(m.body).not.toMatch(/\d{4,}/);
  });
});
