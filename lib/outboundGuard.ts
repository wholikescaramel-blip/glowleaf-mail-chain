// Last line of defence. Runs inside sendEmail() on every outgoing email and throws if a rule would be broken.
import { findGuardAmounts } from "./fees";
import type { State } from "./machine/types";
import { isTerminal } from "./machine/types";
import { SUMMARY_SUBJECT } from "./summary";

export type CreatorEmailKind =
  | "invite" | "reminder" | "clarify" | "counter_at_max" | "confirm_fee" | "deal_confirmed" | "polite_no" | "holding";
export type ManagerEmailKind = "escalation" | "summary" | "rejection";
export type EmailKind = CreatorEmailKind | ManagerEmailKind;

export const isManagerKind = (k: EmailKind): k is ManagerEmailKind => k === "escalation" || k === "summary" || k === "rejection";

/** What the guard needs to know about the invitation an email belongs to. */
export interface GuardInvitation {
  id: string;
  maxFee: number;
  state: State;
  doNotContact: boolean;
  closingSent: boolean;
  escalationSent: boolean;
  creatorEmail: string;
  managerEmail: string;
}

export interface GuardEmail {
  kind: EmailKind;
  to: string;
  subject: string;
  body: string;
}

export type BlockCode =
  | "BAD_SUBJECT"
  | "FEE_ABOVE_MAX"
  | "DO_NOT_CONTACT"
  | "TERMINAL_STATE"
  | "WRONG_RECIPIENT"
  | "ESCALATION_ALREADY_SENT"
  | "MISSING_INVITATION";

export class OutboundBlockedError extends Error {
  constructor(public readonly code: BlockCode, message: string) {
    super(message);
    this.name = "OutboundBlockedError";
  }
}

/** The single closing message each terminal state may still send, once. NO_RESPONSE sends nothing, ever. */
const CLOSING_KIND: Partial<Record<State, CreatorEmailKind>> = {
  CONFIRMED: "deal_confirmed",
  DECLINED: "polite_no",
  ESCALATED: "holding",
};

const norm = (s: string) => s.trim().toLowerCase();

export function checkOutbound(inv: GuardInvitation | null, email: GuardEmail): void {
  // Manager emails: exact subjects, correct recipient. Creator-facing rules below do not apply
  // (an escalation legitimately quotes the creator's over-max ask).
  if (email.kind === "summary") {
    if (email.subject !== SUMMARY_SUBJECT) throw new OutboundBlockedError("BAD_SUBJECT", `Summary subject must be exactly "${SUMMARY_SUBJECT}".`);
    return;
  }
  if (email.kind === "rejection") {
    if (email.subject !== "Creator outreach upload rejected") throw new OutboundBlockedError("BAD_SUBJECT", "Rejection subject is fixed.");
    return;
  }
  if (!inv) throw new OutboundBlockedError("MISSING_INVITATION", `A ${email.kind} email must belong to an invitation.`);

  if (email.kind === "escalation") {
    if (email.subject !== `ESCALATION [${inv.id}]`) throw new OutboundBlockedError("BAD_SUBJECT", `Escalation subject must be exactly "ESCALATION [${inv.id}]".`);
    if (norm(email.to) !== norm(inv.managerEmail)) throw new OutboundBlockedError("WRONG_RECIPIENT", "Escalations go to the manager only.");
    if (inv.escalationSent) throw new OutboundBlockedError("ESCALATION_ALREADY_SENT", `${inv.id} was already escalated.`);
    return;
  }

  // ---- Creator-facing email ----
  if (inv.doNotContact) throw new OutboundBlockedError("DO_NOT_CONTACT", `${inv.id}: creator opted out; nothing may be sent.`); // R12
  if (norm(email.to) !== norm(inv.creatorEmail)) throw new OutboundBlockedError("WRONG_RECIPIENT", `${inv.id}: recipient is not the invited creator.`);
  if (!email.subject.startsWith(`[${inv.id}]`)) throw new OutboundBlockedError("BAD_SUBJECT", `Creator subject must start with [${inv.id}].`);

  // R4: no currency amount above max_fee, in any notation.
  const over = findGuardAmounts(email.body).filter((n) => n > inv.maxFee);
  if (over.length > 0) throw new OutboundBlockedError("FEE_ABOVE_MAX", `${inv.id}: body contains ${over.join(", ")} which is above max fee ${inv.maxFee}.`);

  // Terminal invitations may only send their single closing message.
  if (isTerminal(inv.state)) {
    if (CLOSING_KIND[inv.state] !== email.kind || inv.closingSent) {
      throw new OutboundBlockedError("TERMINAL_STATE", `${inv.id} is ${inv.state}; only one closing message is allowed (${email.kind} was refused).`);
    }
  }
}
