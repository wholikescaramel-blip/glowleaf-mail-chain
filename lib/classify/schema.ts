import { z } from "zod";

export const ClassifierResultSchema = z.object({
  intent: z.enum(["accept", "decline", "counter", "question", "unclear"]),
  requested_fee: z.number().nullable(),
  asks_exclusivity: z.boolean(),
  asks_ad_reuse: z.boolean(),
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
  other_requests: [],
  opt_out: false,
  confidence: 0,
};
