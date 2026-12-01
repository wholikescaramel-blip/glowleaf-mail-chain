// What the brief (campaign, product, deliverables) itself says about exclusivity and ad reuse.
// The problem statement: if a creator asks for either and "the brief doesn't mention it", the system neither agrees nor
// refuses and the manager decides. When the brief DOES mention it, the ask is not a gap in the brief:
//   - the brief rules it out ("no exclusivity", "organic only")  -> the answer is a polite no
//   - the brief includes it ("3 months exclusivity included")     -> it is already in scope, nothing to escalate
export type BriefStance = "silent" | "forbidden" | "included";
export interface BriefTerms {
  exclusivity: BriefStance;
  adReuse: BriefStance;
}

export const SILENT_BRIEF: BriefTerms = { exclusivity: "silent", adReuse: "silent" };

const NEG = String.raw`\b(no|not|non|without|never|excluding|exclude|cannot|can't|cant|isn't|don't|doesn't|won't)\b`;

const EXCLUSIVITY = /exclusiv/i;
const EXCLUSIVITY_FORBIDDEN = new RegExp(
  String.raw`${NEG}[^.;\n]{0,30}exclusiv|non-?exclusive|exclusiv\w*[^.;\n]{0,25}\b(not (allowed|permitted|included|offered|required|possible)|prohibited|n/a|unavailable)\b`,
  "i",
);

const AD_REUSE = /\b(paid (ads?|media|promotion|partnership)|ads?\s+(rights|usage|reuse)|ad reuse|usage rights|re-?use|whitelist\w*|repurpos\w*|organic only|only organic|organic use)\b/i;
const AD_REUSE_FORBIDDEN = new RegExp(
  String.raw`${NEG}[^.;\n]{0,30}(paid|ads?\b|usage rights|re-?use|whitelist|repurpos)|\borganic (use )?only\b|\bonly organic\b|(usage rights|re-?use|paid ads?)[^.;\n]{0,25}\b(not (allowed|permitted|included|offered)|prohibited)\b`,
  "i",
);

function stance(text: string, mention: RegExp, forbidden: RegExp): BriefStance {
  if (!mention.test(text)) return "silent";
  return forbidden.test(text) ? "forbidden" : "included";
}

/** Reads the brief text. Only the brief fields count, never the creator's message. */
export function briefTerms(fields: { campaign?: string; product?: string; deliverables?: string }): BriefTerms {
  const text = [fields.campaign, fields.product, fields.deliverables].filter(Boolean).join(" . ");
  return {
    exclusivity: stance(text, EXCLUSIVITY, EXCLUSIVITY_FORBIDDEN),
    adReuse: stance(text, AD_REUSE, AD_REUSE_FORBIDDEN),
  };
}
