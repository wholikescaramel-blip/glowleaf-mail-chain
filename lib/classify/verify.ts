import { feeAppearsInText } from "../fees";
import type { ClassifierResult } from "./schema";

export const MIN_CONFIDENCE = 0.6;

/**
 * R9 names exactly three kinds of out-of-brief ask: extra deliverables, a changed deadline, a product swap.
 * The classifier lists any extra thing a creator mentions ("freedom for creativity", "share your past work"),
 * so code keeps only the requests that actually change the terms. Everything else is conversation, not an escalation.
 */
const R9_PATTERNS: RegExp[] = [
  // extra deliverables: "1 more story", "two extra reels", "add a carousel"
  /\b(extra|additional|more|another|add(ing)?)\b.{0,30}\b(reels?|posts?|stor(y|ies)|videos?|deliverables?|shorts?|carousels?|photos?)\b/i,
  // changed deadline
  /\b(deadline|due date|posting date|timeline)\b/i,
  /\b(extend|extension|postpone|reschedul\w*|delay|push (it )?back)\b/i,
  // product swap
  /\b(swap|replace|different|alternate|alternative|instead of)\b.{0,25}\b(product|item)\b/i,
  /\b(product|item)\b.{0,25}\b(swap|change|different|instead)\b/i,
];

export const isR9Request = (text: string) => R9_PATTERNS.some((re) => re.test(text));

/**
 * Code-side checks on whatever the classifier returned. The LLM output is a claim about the
 * reply, so we check it against the reply text before the state machine sees it.
 *  - requested_fee must literally appear in the reply (12k, 12,000, Rs 12000, 12000/-)
 *  - other_requests keeps only R9-type asks (extra deliverables, deadline change, product swap)
 *  - confidence below 0.6 becomes "unclear" (safety flags are kept: escalation and opt-out still apply)
 */
export function verifyClassification(result: ClassifierResult, replyText: string): ClassifierResult {
  const out: ClassifierResult = { ...result, other_requests: result.other_requests.filter(isR9Request) };
  if (out.requested_fee !== null && !feeAppearsInText(out.requested_fee, replyText)) out.requested_fee = null;
  if (out.confidence < MIN_CONFIDENCE) {
    out.intent = "unclear";
    out.requested_fee = null;
  }
  return out;
}
