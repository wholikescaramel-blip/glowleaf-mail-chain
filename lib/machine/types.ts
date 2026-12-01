import type { ClassifierResult } from "../classify/schema";
import { SILENT_BRIEF, type BriefTerms } from "../brief";

export type State = "PENDING" | "CLARIFYING" | "CONFIRMED" | "DECLINED" | "NO_RESPONSE" | "ESCALATED";
export type TerminalState = "CONFIRMED" | "DECLINED" | "NO_RESPONSE" | "ESCALATED";

export const TERMINAL_STATES: readonly TerminalState[] = ["CONFIRMED", "DECLINED", "NO_RESPONSE", "ESCALATED"];
export const isTerminal = (s: State): s is TerminalState => (TERMINAL_STATES as readonly string[]).includes(s);

/** The part of an invitation the state machine reads and writes. No contact details, no I/O. */
export interface InvitationCore {
  id: string;
  standardFee: number;
  maxFee: number;
  state: State;
  agreedFee: number | null;
  /** The fee currently on the table (starts at standardFee). */
  offeredFee: number;
  /** The one fee stated in our last outbound message, or null if it stated none. Drives R6/R7. */
  lastStatedFee: number | null;
  counterUsed: boolean;
  clarifyUsed: boolean;
  reminderSent: boolean;
  doNotContact: boolean;
  escalationSent: boolean;
  closingSent: boolean;
  hasReplied: boolean;
  /** They asked for creative freedom. Decided only once a fee is agreed: then it is flagged for the manager. */
  creativeAsk: boolean;
  escalationReason: string | null;
  /** What the brief says about exclusivity and ad reuse (derived from the roster text, not stored). */
  brief: BriefTerms;
}

export type Event =
  | { type: "REPLY"; result: ClassifierResult }
  | { type: "REMINDER_DUE" }
  | { type: "NO_RESPONSE_DUE" }
  | { type: "FORCE_CLOSE" };

export type CreatorTemplate =
  | "reminder"
  | "clarify"
  | "counter_at_max"
  | "confirm_fee"
  | "deal_confirmed"
  | "polite_no"
  | "holding";

export type Action =
  | { type: "SEND_CREATOR"; template: CreatorTemplate; fee: number | null }
  | { type: "ESCALATE"; reason: string };

export interface TransitionResult {
  next: InvitationCore;
  actions: Action[];
}

export function newInvitationCore(init: { id: string; standardFee: number; maxFee: number; brief?: BriefTerms }): InvitationCore {
  return {
    id: init.id,
    standardFee: init.standardFee,
    maxFee: init.maxFee,
    state: "PENDING",
    agreedFee: null,
    offeredFee: init.standardFee, // R1
    lastStatedFee: init.standardFee, // the invite states exactly this one fee
    counterUsed: false,
    clarifyUsed: false,
    reminderSent: false,
    doNotContact: false,
    escalationSent: false,
    closingSent: false,
    hasReplied: false,
    creativeAsk: false,
    escalationReason: null,
    brief: init.brief ?? SILENT_BRIEF,
  };
}
