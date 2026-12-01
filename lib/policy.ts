import type { ExclusivityPolicy } from "./machine/types";

/** EXCLUSIVITY_POLICY=escalate (default, rule R8) or decline (hard no, polite refusal). */
export function loadExclusivityPolicy(env: Record<string, string | undefined> = process.env): ExclusivityPolicy {
  return env.EXCLUSIVITY_POLICY?.trim().toLowerCase() === "decline" ? "decline" : "escalate";
}
