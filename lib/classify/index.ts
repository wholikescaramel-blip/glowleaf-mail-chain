import type { Classify } from "../campaign";
import { geminiGenerateFn, makeGeminiClassifier } from "./gemini";
import { heuristicClassify } from "./heuristic";

/** Gemini when GEMINI_API_KEY and GEMINI_MODEL are set; otherwise the offline keyword classifier (local runs, CI). */
export function getClassifier(env: Record<string, string | undefined> = process.env): Classify {
  const key = env.GEMINI_API_KEY?.trim();
  const model = env.GEMINI_MODEL?.trim();
  if (key && model) return makeGeminiClassifier(geminiGenerateFn(key, model));
  return async ({ replyText }) => heuristicClassify(replyText);
}
