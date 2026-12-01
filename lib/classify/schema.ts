import { z } from "zod";

export const ClassifierResultSchema = z.object({
  intent: z.enum(["accept", "decline", "counter", "question", "unclear"]),
  requested_fee: z.number().nullable(),
  asks_exclusivity: z.boolean(),
  asks_ad_reuse: z.boolean(),
  /** Wants creative freedom or control over how they make the content (their own style or way). */
  asks_creative_control: z.boolean().default(false),
  other_requests: z.array(z.string()),
  opt_out: z.boolean(),
  confidence: z.number().min(0).max(1),
});

export type ClassifierResult = z.infer<typeof ClassifierResultSchema>;

export const UNCLEAR: ClassifierResult = {
  intent: "unclear",
  requested_fee: null,
  asks_exclusivity: false,
  asks_ad_reuse: false,
  asks_creative_control: false,
  other_requests: [],
  opt_out: false,
  confidence: 0,
};
