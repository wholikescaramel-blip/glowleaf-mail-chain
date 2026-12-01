// The deterministic brain. Pure: (invitation, event) -> { next, actions }. No I/O, no clock, no LLM.
// Precedence when rules collide: R12 opt-out > R8/R9 escalation > R4 fee ceiling > R7 clear-yes > R3 > R10 > R11.
import type { ClassifierResult } from "../classify/schema";
import { formatFee } from "../fees";
import {
  isTerminal,
  type Action,
  type CreatorTemplate,
  type Event,
  type InvitationCore,
  type State,
  type TransitionResult,
} from "./types";

export class FeeCeilingError extends Error {}

const STATES_FEE = new Set<CreatorTemplate>(["counter_at_max", "confirm_fee", "deal_confirmed", "reminder"]);

class Builder {
  next: InvitationCore;
  actions: Action[] = [];
  constructor(inv: InvitationCore) {
    this.next = { ...inv };
  }
  send(template: CreatorTemplate, fee: number | null = null) {
    // R4, defence in depth: the machine itself refuses to quote above max.
    if (fee !== null && fee > this.next.maxFee) {
      throw new FeeCeilingError(`Refusing to quote ${fee} above max ${this.next.maxFee} for ${this.next.id}`);
    }
    this.actions.push({ type: "SEND_CREATOR", template, fee });
    this.next.lastStatedFee = STATES_FEE.has(template) ? fee : null;
    // A fee is on the table again, so we are no longer waiting on a clarification.
    if (STATES_FEE.has(template) && this.next.state === "CLARIFYING") this.next.state = "PENDING";
  }
  setState(s: State) {
    this.next.state = s;
  }
  done(): TransitionResult {
    return { next: this.next, actions: this.actions };
  }
}

function escalate(b: Builder, reason: string): TransitionResult {
  b.setState("ESCALATED");
  b.next.escalationReason = reason;
  b.actions.push({ type: "ESCALATE", reason });
  b.send("holding"); // neutral: mentions neither agreement nor refusal
  return b.done();
}

function confirmDeal(b: Builder, fee: number): TransitionResult {
  // Fee first, creativity second: a fee that works is not a deal while they also want creative freedom. The manager decides.
  if (b.next.creativeAsk) {
    return escalate(b, `Creator agreed to ${formatFee(fee)} but also wants creative freedom over the content`);
  }
  b.setState("CONFIRMED");
  b.next.agreedFee = fee;
  b.send("deal_confirmed", fee);
  return b.done();
}

/** The creator named a fee. Decide what to put on the table next. */
function negotiate(b: Builder, requested: number): TransitionResult {
  const n = b.next;
  // They name exactly the fee we already offered: a clear yes to a specific fee (R6/R7).
  if (requested === n.offeredFee) return confirmDeal(b, requested);
  // R5: never below standard, never negotiate downward.
  if (requested < n.standardFee) {
    n.offeredFee = n.standardFee;
    b.send("confirm_fee", n.standardFee);
    return b.done();
  }
  // R2: within the approved ceiling, restate and wait for a clear yes.
  if (requested <= n.maxFee) {
    n.offeredFee = requested;
    b.send("confirm_fee", requested);
    return b.done();
  }
  // R3: above the ceiling. One counter at exactly max, then a polite no.
  if (!n.counterUsed) {
    n.counterUsed = true;
    n.offeredFee = n.maxFee;
    b.send("counter_at_max", n.maxFee);
    return b.done();
  }
  b.setState("DECLINED");
  b.send("polite_no");
  return b.done();
}

/** R10: one clarification, then treat as a no. */
function unclear(b: Builder): TransitionResult {
  if (!b.next.clarifyUsed) {
    b.next.clarifyUsed = true;
    b.setState("CLARIFYING");
    b.send("clarify");
    return b.done();
  }
  b.setState("DECLINED");
  return b.done();
}

function onReply(inv: InvitationCore, r: ClassifierResult): TransitionResult {
  const b = new Builder(inv);
  b.next.hasReplied = true;

  // R12: highest precedence. Flag, send nothing, mark DECLINED. A finished invitation keeps its outcome.
  if (r.opt_out) {
    b.next.doNotContact = true;
    if (!isTerminal(inv.state)) b.setState("DECLINED");
    return b.done();
  }
  if (isTerminal(inv.state)) return b.done(); // late replies change nothing

  // R8 applies only when the brief is silent. If the brief itself rules exclusivity or ad reuse out, the answer is a polite no.
  const asksForbidden = (r.asks_exclusivity && inv.brief.exclusivity === "forbidden") || (r.asks_ad_reuse && inv.brief.adReuse === "forbidden");
  if (asksForbidden) {
    b.setState("DECLINED");
    b.send("polite_no");
    return b.done();
  }

  // R8/R9: out-of-brief asks are never decided by the system, even alongside a fee ask.
  // An ask the brief already covers ("exclusivity included") is not out of brief.
  const reasons: string[] = [];
  if (r.asks_exclusivity && inv.brief.exclusivity === "silent") reasons.push("asks for exclusivity");
  if (r.asks_ad_reuse && inv.brief.adReuse === "silent") reasons.push("asks for the right to reuse content in ads");
  for (const o of r.other_requests) reasons.push(`asks: ${o}`);
  if (reasons.length > 0) return escalate(b, `Creator ${reasons.join("; ")}`);

  if (r.asks_creative_control) b.next.creativeAsk = true;

  switch (r.intent) {
    case "decline":
      b.setState("DECLINED");
      return b.done();
    case "accept": {
      const stated = inv.lastStatedFee;
      // "Yes, but 15k" is a counter, not an acceptance of what we stated.
      if (r.requested_fee !== null && r.requested_fee !== stated) return negotiate(b, r.requested_fee);
      if (stated !== null) return confirmDeal(b, stated); // R6/R7
      // R7: our last message stated no single fee, so "sounds good" is not a deal. Put one fee on the table.
      b.send("confirm_fee", inv.offeredFee);
      return b.done();
    }
    case "counter":
      return r.requested_fee === null ? unclear(b) : negotiate(b, r.requested_fee);
    case "unclear":
    default:
      return unclear(b);
  }
}

function onTimer(inv: InvitationCore, ev: Exclude<Event, { type: "REPLY" }>): TransitionResult {
  const b = new Builder(inv);
  if (isTerminal(inv.state)) return b.done();
  switch (ev.type) {
    case "REMINDER_DUE": // R11: one reminder, only to someone who has not replied at all
      if (!inv.hasReplied && !inv.reminderSent && !inv.doNotContact) {
        b.next.reminderSent = true;
        b.send("reminder", inv.offeredFee);
      }
      return b.done();
    case "NO_RESPONSE_DUE": // still silent after the reminder: never contact again
      if (!inv.hasReplied && inv.reminderSent) b.setState("NO_RESPONSE");
      return b.done();
    case "FORCE_CLOSE":
      b.setState(inv.state === "CLARIFYING" ? "DECLINED" : "NO_RESPONSE");
      return b.done();
  }
}

export function transition(inv: InvitationCore, event: Event): TransitionResult {
  return event.type === "REPLY" ? onReply(inv, event.result) : onTimer(inv, event);
}
