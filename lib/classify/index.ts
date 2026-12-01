import type { Classify } from "../campaign";
import { geminiGenerateFn, makeGeminiClassifier } from "./gemini";
import { heuristicClassify } from "./heuristic";

const offline: Classify = async ({ replyText }) => heuristicClassify(replyText);

/**
 * Gemini when GEMINI_API_KEY and GEMINI_MODEL are set; otherwise the offline keyword classifier (local runs, CI).
 *
 * `offlineFallback` is for the one-shot test-mode endpoint only: if Gemini is still unavailable after its quick
 * retries, label with the offline classifier rather than lose the reply (there is no later tick to retry it).
 * The live tick never sets it: there an unavailable classifier leaves the message unprocessed and retries later.
 */
export function getClassifier(
  env: Record<string, string | undefined> = process.env,
  opts: { offlineFallback?: boolean } = {},
): Classify {
  const key = env.GEMINI_API_KEY?.trim();
  const model = env.GEMINI_MODEL?.trim();
  if (!key || !model) return offline;
  // GEMINI_FALLBACK_MODELS: comma-separated models to try when the primary is overloaded or rate limited.
  const fallbacks = (env.GEMINI_FALLBACK_MODELS ?? "").split(",").map((m) => m.trim()).filter((m) => m && m !== model);
  const gemini = makeGeminiClassifier(geminiGenerateFn(key, [model, ...fallbacks]));
  if (!opts.offlineFallback) return gemini;
  return withOfflineFallback(gemini, offline);
}

/**
 * Test-mode wrapper: Gemini first, but never slower than a budget. Each reply gets at most `callLimitMs`; once `budgetMs`
 * has passed for the whole request, every remaining reply goes straight to the offline classifier. Without this, a
 * rate-limited or overloaded model made a long run take minutes (there is no later tick to retry in test mode).
 */
export function withOfflineFallback(
  primary: Classify,
  fallback: Classify,
  limits: { callLimitMs?: number; budgetMs?: number; now?: () => number } = {},
): Classify {
  const { callLimitMs = 9_000, budgetMs = 25_000, now = Date.now } = limits;
  const deadline = now() + budgetMs;
  return async (input) => {
    if (now() >= deadline) return fallback(input);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const limit = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("classifier call limit")), callLimitMs); });
      return await Promise.race([primary(input), limit]);
    } catch {
      return fallback(input);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}
