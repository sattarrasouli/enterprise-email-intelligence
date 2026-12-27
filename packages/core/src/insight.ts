import { z } from "zod";
import type { SanitizedText } from "./sanitized.js";

export const CATEGORIES = [
  "customer_request",
  "sales",
  "billing",
  "scheduling",
  "legal",
  "recruiting",
  "internal",
  "notification",
  "newsletter",
  "personal",
  "other",
] as const;
export type Category = (typeof CATEGORIES)[number];

/** 1 is the most urgent. */
export const PRIORITIES = [1, 2, 3, 4] as const;
export type Priority = (typeof PRIORITIES)[number];

/** What a model has to return for one email. Lengths are cut afterwards: a long answer is no reason to ask again. */
export const InsightOutputSchema = z.object({
  category: z.enum(CATEGORIES),
  priority: z.number().int().min(1).max(4),
  summary: z.string().min(1),
  actionItems: z.array(z.string().min(1)),
  deadlines: z.array(z.object({ what: z.string().min(1), when: z.string().min(1) })),
  needsReply: z.boolean(),
  confidence: z.number().min(0).max(1),
});
export type InsightOutput = z.infer<typeof InsightOutputSchema>;

/** An answer about sanitized text, checked again, so it is safe to store and to show to a model. */
export type EmailInsight = {
  category: Category;
  priority: Priority;
  summary: SanitizedText;
  actionItems: SanitizedText[];
  deadlines: { what: SanitizedText; when: SanitizedText }[];
  needsReply: boolean;
  confidence: number;
};
