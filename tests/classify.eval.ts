// Live evaluation of the Gemini classifier on the labelled set. Run with:  npm run eval
// Needs GEMINI_API_KEY and GEMINI_MODEL; skipped otherwise. Not part of the default test run (network, cost, nondeterminism).
import { describe, expect, it } from "vitest";
import { geminiGenerateFn, makeGeminiClassifier } from "../lib/classify/gemini";
import { verifyClassification } from "../lib/classify/verify";
import { DATASET } from "./classify.dataset";

const key = process.env.GEMINI_API_KEY;
const model = process.env.GEMINI_MODEL;

describe.skipIf(!key || !model)("Gemini classifier eval", () => {
  it("agrees with the labels", { timeout: 600_000 }, async () => {
    const classify = makeGeminiClassifier(geminiGenerateFn(key!, model!));
    const miss: string[] = [];
    let intentOk = 0, feeOk = 0, flagsOk = 0;
    for (const d of DATASET) {
      await new Promise((r) => setTimeout(r, 4300)); // stay under the free tier's 15 requests per minute
      const raw = await classify({ ourLastMessage: "Fee: ₹10,000", offeredFee: 10000, standardFee: 10000, maxFee: 14000, replyText: d.text });
      const r = verifyClassification(raw, d.text);
      const flagMatch =
        r.asks_exclusivity === !!d.exclusivity && r.asks_ad_reuse === !!d.adReuse && r.opt_out === !!d.optOut &&
        (r.other_requests.length > 0) === !!d.other;
      if (r.intent === d.intent) intentOk++;
      if (r.requested_fee === d.fee) feeOk++;
      if (flagMatch) flagsOk++;
      if (r.intent !== d.intent || r.requested_fee !== d.fee || !flagMatch) miss.push(`${JSON.stringify(d.text)} -> ${JSON.stringify(r)}`);
    }
    const n = DATASET.length;
    console.log(`intent ${intentOk}/${n}, fee ${feeOk}/${n}, flags ${flagsOk}/${n}\n${miss.join("\n")}`);
    expect(flagsOk / n).toBeGreaterThanOrEqual(0.85);
    expect(feeOk / n).toBeGreaterThanOrEqual(0.85);
    expect(intentOk / n).toBeGreaterThanOrEqual(0.8);
  });
});
