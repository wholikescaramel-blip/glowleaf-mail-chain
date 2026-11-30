import type { Event, InvitationCore } from "./machine/types";
import { isTerminal } from "./machine/types";

export interface TimingConfig {
  reminderAfterMin: number;
  noResponseAfterMin: number;
  forceCloseAfterMin: number;
  hardDeadlineMin: number;
}

export const DEFAULT_TIMING: TimingConfig = {
  reminderAfterMin: 45,
  noResponseAfterMin: 90,
  forceCloseAfterMin: 105,
  hardDeadlineMin: 120,
};

const num = (v: string | undefined, d: number) => {
  const n = v === undefined || v.trim() === "" ? NaN : Number(v);
  return Number.isFinite(n) && n >= 0 ? n : d;
};

export function loadTimingConfig(env: Record<string, string | undefined> = process.env): TimingConfig {
  return {
    reminderAfterMin: num(env.REMINDER_AFTER_MIN, DEFAULT_TIMING.reminderAfterMin),
    noResponseAfterMin: num(env.NO_RESPONSE_AFTER_MIN, DEFAULT_TIMING.noResponseAfterMin),
    forceCloseAfterMin: num(env.FORCE_CLOSE_AFTER_MIN, DEFAULT_TIMING.forceCloseAfterMin),
    hardDeadlineMin: num(env.HARD_DEADLINE_MIN, DEFAULT_TIMING.hardDeadlineMin),
  };
}

/**
 * "What is due now?" for one invitation, given minutes since upload. Time-based and idempotent:
 * never assumes the tick ran on schedule. At most one event per call, and a reminder and a
 * NO_RESPONSE can never fire in the same call (silence must be observed *after* the reminder).
 */
export function dueTimerEvent(inv: InvitationCore, elapsedMin: number, cfg: TimingConfig): Event | null {
  if (isTerminal(inv.state)) return null;
  if (elapsedMin >= cfg.forceCloseAfterMin) return { type: "FORCE_CLOSE" };
  if (elapsedMin >= cfg.noResponseAfterMin && inv.reminderSent) return { type: "NO_RESPONSE_DUE" };
  if (elapsedMin >= cfg.reminderAfterMin && !inv.reminderSent && !inv.hasReplied && !inv.doNotContact) return { type: "REMINDER_DUE" };
  return null;
}
