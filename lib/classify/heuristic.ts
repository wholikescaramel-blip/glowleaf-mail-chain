// Offline fallback classifier, used only when no GEMINI_API_KEY is configured (local runs, CI, demos).
// Same contract as the Gemini classifier. Like it, it only labels language; code still decides everything.
import { extractAmounts } from "../fees";
import { UNCLEAR, type ClassifierResult } from "./schema";

const OPT_OUT = /\b(do not|don't|dont|stop|never)\s+(email|mail|contact|message|write)|unsubscribe|remove me|take me off|no more emails/i;
const EXCLUSIVITY = /exclusiv/i;
const AD_REUSE = /\b(re-?use|repurpose|usage rights|whitelist(ing)?|paid (ads?|media|promotion)|(in|for|as) (your |the )?(brand'?s? )?ads?\b|run (it |this )?as (an )?ad)/i;
const OTHER_REQS: [RegExp, string][] = [
  [/\b(extra|additional|more)\s+(reels?|posts?|stories|story|videos?|deliverables?)/i, "extra deliverables"],
  [/\b(extend|change|move|push)\b.{0,25}\bdeadline|\bdeadline\b.{0,25}\b(extend|change|move|push)/i, "changed deadline"],
  [/\b(swap|replace|different|another)\s+(the\s+)?product/i, "product swap"],
];
const CREATIVE = /creative (freedom|control|liberty)|freedom (for|to|in|of) (my )?(creativ|style|content)|my own (way|style)|my way of making/i;
const DECLINE = /\b(not interested|no thanks|no thank you|pass|decline|can'?t do|cannot|unable|won'?t|not available|nahi|nahin)\b|^\s*no\b/i;
const ACCEPT = /\b(yes|yep|yeah|sure|ok(ay)?|sounds good|deal|agreed?|accept(ed)?|confirmed?|done|works for me|let'?s do it|haan|ha|theek hai|thik hai|chalega|pakka|badhiya)\b/i;

export function heuristicClassify(replyText: string): ClassifierResult {
  const text = replyText.trim();
  if (!text) return { ...UNCLEAR };
  const amounts = extractAmounts(text);
  const requested = amounts.length > 0 ? amounts[amounts.length - 1] : null;
  const other = OTHER_REQS.filter(([re]) => re.test(text)).map(([, label]) => label);
  const opt_out = OPT_OUT.test(text);

  let intent: ClassifierResult["intent"] = "unclear";
  let confidence = 0.4;
  if (opt_out || (DECLINE.test(text) && requested === null)) {
    intent = "decline";
    confidence = 0.9;
  } else if (requested !== null) {
    intent = "counter";
    confidence = 0.85;
  } else if (ACCEPT.test(text)) {
    intent = "accept";
    confidence = 0.85;
  } else if (text.includes("?")) {
    intent = "question";
    confidence = 0.75;
  }
  return {
    intent,
    requested_fee: intent === "counter" ? requested : null,
    asks_exclusivity: EXCLUSIVITY.test(text),
    asks_ad_reuse: AD_REUSE.test(text),
    asks_creative_control: CREATIVE.test(text),
    other_requests: other,
    opt_out,
    confidence,
  };
}
