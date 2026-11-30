import { feeAppearsInText } from "../fees";
import type { ClassifierResult } from "./schema";

export const MIN_CONFIDENCE = 0.6;

/**
 * Code-side checks on whatever the classifier returned. The LLM output is a claim about the
 * reply, so we check it against the reply text before the state machine sees it.
 *  - requested_fee must literally appear in the reply (12k, 12,000, Rs 12000, 12000/-)
 *  - confidence below 0.6 becomes "unclear" (safety flags are kept: escalation and opt-out still apply)
 */
export function verifyClassification(result: ClassifierResult, replyText: string): ClassifierResult {
  const out: ClassifierResult = { ...result, other_requests: [...result.other_requests] };
  if (out.requested_fee !== null && !feeAppearsInText(out.requested_fee, replyText)) out.requested_fee = null;
  if (out.confidence < MIN_CONFIDENCE) {
    out.intent = "unclear";
    out.requested_fee = null;
  }
  return out;
}
