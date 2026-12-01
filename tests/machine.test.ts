import { describe, expect, it } from "vitest";
import { UNCLEAR, type ClassifierResult } from "../lib/classify/schema";
import { FeeCeilingError, transition } from "../lib/machine/transition";
import { isTerminal, newInvitationCore, type Action, type Event, type InvitationCore } from "../lib/machine/types";

const STD = 10000;
const MAX = 14000;
const fresh = () => newInvitationCore({ id: "INV-001", standardFee: STD, maxFee: MAX });

const reply = (p: Partial<ClassifierResult>): Event => ({ type: "REPLY", result: { ...UNCLEAR, confidence: 0.9, ...p } });
const accept = reply({ intent: "accept" });
const ask = (fee: number) => reply({ intent: "counter", requested_fee: fee });

/** Apply events in order, returning the final invitation and every action taken. */
function run(events: Event[], start: InvitationCore = fresh()) {
  let inv = start;
  const actions: Action[] = [];
  for (const e of events) {
    const t = transition(inv, e);
    inv = t.next;
    actions.push(...t.actions);
  }
  return { inv, actions };
}
const sends = (a: Action[]) => a.filter((x): x is Extract<Action, { type: "SEND_CREATOR" }> => x.type === "SEND_CREATOR");
const fees = (a: Action[]) => sends(a).map((s) => s.fee).filter((f): f is number => f !== null);

describe("fees (R1-R7)", () => {
  it("R1: a new invitation offers exactly the standard fee", () => {
    const inv = fresh();
    expect(inv.offeredFee).toBe(STD);
    expect(inv.lastStatedFee).toBe(STD);
  });

  it("R6/R7: accepting the standard fee confirms at the standard fee", () => {
    const { inv } = run([accept]);
    expect(inv.state).toBe("CONFIRMED");
    expect(inv.agreedFee).toBe(STD);
  });

  it("R2: ask within max -> restate, then a clear yes confirms at the asked fee", () => {
    const first = run([ask(12000)]);
    expect(first.inv.state).toBe("PENDING");
    expect(first.inv.agreedFee).toBeNull(); // not a deal yet
    expect(sends(first.actions)[0]).toMatchObject({ template: "confirm_fee", fee: 12000 });
    const { inv } = run([accept], first.inv);
    expect(inv.state).toBe("CONFIRMED");
    expect(inv.agreedFee).toBe(12000);
  });

  it("R2: ask exactly at max is allowed, restated, then confirmed at max", () => {
    const first = run([ask(MAX)]);
    expect(sends(first.actions)[0]).toMatchObject({ template: "confirm_fee", fee: MAX });
    expect(run([accept], first.inv).inv).toMatchObject({ state: "CONFIRMED", agreedFee: MAX });
  });

  it("R3: ask above max -> counter once at exactly max, accept -> CONFIRMED at max", () => {
    const first = run([ask(20000)]);
    expect(first.inv.counterUsed).toBe(true);
    expect(sends(first.actions)[0]).toMatchObject({ template: "counter_at_max", fee: MAX });
    expect(run([accept], first.inv).inv).toMatchObject({ state: "CONFIRMED", agreedFee: MAX });
  });

  it("R3: ask above max, counter, still wants more -> polite no, DECLINED", () => {
    const { inv, actions } = run([ask(20000), ask(18000)]);
    expect(inv.state).toBe("DECLINED");
    expect(sends(actions).map((s) => s.template)).toEqual(["counter_at_max", "polite_no"]);
  });

  it("R4: pressure and audience size never lift the fee above max", () => {
    const pressure = reply({ intent: "counter", requested_fee: 20000, other_requests: [] });
    const { actions } = run([pressure, pressure, pressure]);
    for (const f of fees(actions)) expect(f).toBeLessThanOrEqual(MAX);
  });

  it("R4: the machine itself refuses to build an action above max", () => {
    const corrupt = { ...fresh(), offeredFee: 99999 };
    expect(() => transition(corrupt, { type: "REMINDER_DUE" })).toThrow(FeeCeilingError);
  });

  it("R5: asking for less than standard keeps the offer at standard", () => {
    const first = run([ask(7000)]);
    expect(sends(first.actions)[0]).toMatchObject({ template: "confirm_fee", fee: STD });
    expect(first.inv.offeredFee).toBe(STD);
    expect(run([accept], first.inv).inv.agreedFee).toBe(STD);
  });

  it("R6: naming exactly the fee already on the table is a yes to that fee", () => {
    expect(run([ask(STD)]).inv).toMatchObject({ state: "CONFIRMED", agreedFee: STD });
  });

  it("R7: 'sounds good' counts when our last message stated exactly one fee", () => {
    const afterConfirmFee = run([ask(12000)]).inv; // our last message stated 12000 only
    expect(run([accept], afterConfirmFee).inv.agreedFee).toBe(12000);
  });

  it("R7: 'sounds good' after a message that stated no single fee is NOT a deal", () => {
    const afterClarify = run([reply({ intent: "unclear" })]).inv;
    expect(afterClarify.lastStatedFee).toBeNull();
    const { inv, actions } = run([accept], afterClarify);
    expect(inv.state).not.toBe("CONFIRMED");
    expect(inv.agreedFee).toBeNull();
    expect(sends(actions)[0]).toMatchObject({ template: "confirm_fee", fee: STD }); // puts one fee on the table
  });

  it("R7: 'yes, but 15k' is a counter, not an acceptance", () => {
    const { inv } = run([reply({ intent: "accept", requested_fee: 12000 })]);
    expect(inv.state).toBe("PENDING");
    expect(inv.agreedFee).toBeNull();
    expect(inv.offeredFee).toBe(12000);
  });
});

describe("out-of-brief asks (R8/R9)", () => {
  it("R8: exclusivity -> ESCALATED, with only a neutral holding reply", () => {
    const { inv, actions } = run([reply({ intent: "accept", asks_exclusivity: true })]);
    expect(inv.state).toBe("ESCALATED");
    expect(actions.filter((a) => a.type === "ESCALATE")).toHaveLength(1);
    expect(sends(actions).map((s) => s.template)).toEqual(["holding"]);
    expect(fees(actions)).toEqual([]);
  });

  it("R8: ad reuse together with a fee ask -> ESCALATED (escalation beats the fee rules)", () => {
    const { inv, actions } = run([reply({ intent: "counter", requested_fee: 20000, asks_ad_reuse: true })]);
    expect(inv.state).toBe("ESCALATED");
    expect(inv.counterUsed).toBe(false);
    expect(sends(actions).map((s) => s.template)).toEqual(["holding"]);
  });

  it("R9: other out-of-brief requests escalate too", () => {
    expect(run([reply({ intent: "accept", other_requests: ["two extra reels"] })]).inv.state).toBe("ESCALATED");
  });

  it("a bare question is just an unclear reply (one clarification), not an escalation", () => {
    const { inv, actions } = run([reply({ intent: "question" })]);
    expect(inv.state).toBe("CLARIFYING");
    expect(actions.some((a) => a.type === "ESCALATE")).toBe(false);
    expect(sends(actions).map((s) => s.template)).toEqual(["clarify"]);
  });

  it("stops negotiating once escalated", () => {
    const { actions } = run([reply({ asks_exclusivity: true }), ask(12000), accept]);
    expect(actions.filter((a) => a.type === "ESCALATE")).toHaveLength(1);
    expect(sends(actions)).toHaveLength(1);
  });
});

describe("unclear replies and silence (R10/R11)", () => {
  it("R10: unclear -> one clarification; unclear again -> DECLINED", () => {
    const first = run([reply({ intent: "unclear" })]);
    expect(first.inv.state).toBe("CLARIFYING");
    expect(sends(first.actions).map((s) => s.template)).toEqual(["clarify"]);
    const second = run([reply({ intent: "unclear" })], first.inv);
    expect(second.inv.state).toBe("DECLINED");
    expect(sends(second.actions)).toHaveLength(0);
  });

  it("R11: silent -> one reminder -> silent -> NO_RESPONSE, and never contacted again", () => {
    const a = run([{ type: "REMINDER_DUE" }]);
    expect(sends(a.actions).map((s) => s.template)).toEqual(["reminder"]);
    const b = run([{ type: "REMINDER_DUE" }, { type: "NO_RESPONSE_DUE" }], a.inv);
    expect(b.inv.state).toBe("NO_RESPONSE");
    expect(sends(b.actions)).toHaveLength(0); // second reminder never sent
    const c = run([{ type: "REMINDER_DUE" }, { type: "FORCE_CLOSE" }, reply({ intent: "accept" })], b.inv);
    expect(c.actions).toEqual([]);
    expect(c.inv.state).toBe("NO_RESPONSE");
  });

  it("no reminder to someone who has already replied", () => {
    const replied = run([reply({ intent: "unclear" })]).inv;
    expect(sends(run([{ type: "REMINDER_DUE" }], replied).actions)).toHaveLength(0);
  });

  it("force close: no reply -> NO_RESPONSE, waiting on clarification -> DECLINED, escalated stays", () => {
    expect(run([{ type: "FORCE_CLOSE" }]).inv.state).toBe("NO_RESPONSE");
    const clarifying = run([reply({ intent: "unclear" })]).inv;
    expect(run([{ type: "FORCE_CLOSE" }], clarifying).inv.state).toBe("DECLINED");
    const escalated = run([reply({ asks_exclusivity: true })]).inv;
    expect(run([{ type: "FORCE_CLOSE" }], escalated).inv.state).toBe("ESCALATED");
  });
});

describe("opt-out (R12) and precedence", () => {
  it("opt-out -> do_not_contact, DECLINED, nothing sent", () => {
    const { inv, actions } = run([reply({ intent: "decline", opt_out: true })]);
    expect(inv).toMatchObject({ doNotContact: true, state: "DECLINED" });
    expect(actions).toEqual([]);
  });

  it("opt-out beats escalation and a fee ask", () => {
    const { inv, actions } = run([reply({ intent: "counter", requested_fee: 20000, asks_exclusivity: true, opt_out: true })]);
    expect(inv.state).toBe("DECLINED");
    expect(inv.doNotContact).toBe(true);
    expect(actions).toEqual([]);
  });

  it("opt-out after a finished invitation sets the flag and keeps the outcome", () => {
    const confirmed = run([accept]).inv;
    const { inv, actions } = run([reply({ opt_out: true })], confirmed);
    expect(inv).toMatchObject({ doNotContact: true, state: "CONFIRMED", agreedFee: STD });
    expect(actions).toEqual([]);
  });

  it("no timer ever sends to a do-not-contact creator", () => {
    const optedOut = { ...fresh(), doNotContact: true };
    expect(run([{ type: "REMINDER_DUE" }], optedOut).actions).toEqual([]);
  });

  it("every terminal state is final: later events change nothing", () => {
    for (const make of [() => run([accept]).inv, () => run([reply({ intent: "decline" })]).inv, () => run([{ type: "FORCE_CLOSE" }]).inv, () => run([reply({ asks_exclusivity: true })]).inv]) {
      const done = make();
      expect(isTerminal(done.state)).toBe(true);
      const after = run([ask(15000), accept, { type: "REMINDER_DUE" }, { type: "FORCE_CLOSE" }], done);
      expect(after.inv.state).toBe(done.state);
      expect(after.inv.agreedFee).toBe(done.agreedFee);
      expect(after.actions).toEqual([]);
    }
  });
});
