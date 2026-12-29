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
export type BuiltInCategory = (typeof CATEGORIES)[number];
/** One that an org added in its settings. */
export type CustomCategoryId = `x_${string}`;
export type Category = BuiltInCategory | CustomCategoryId;

export const CATEGORY_NAMES: Record<BuiltInCategory, string> = {
  customer_request: "Customer request",
  sales: "Sales",
  billing: "Billing",
  scheduling: "Scheduling",
  legal: "Legal",
  recruiting: "Recruiting",
  internal: "Internal",
  notification: "Notification",
  newsletter: "Newsletter",
  personal: "Personal",
  other: "Other",
};

export const CustomCategoryIdSchema = z
  .string()
  .regex(/^x_[a-z0-9_]{1,50}$/)
  .transform((id) => id as CustomCategoryId);
/** Any category there can be. An org may have removed a custom one that older mail still has. */
export const CategorySchema = z.union([z.enum(CATEGORIES), CustomCategoryIdSchema]);

/** 1 is the most urgent. */
export const PRIORITIES = [1, 2, 3, 4] as const;
export type Priority = (typeof PRIORITIES)[number];

/** `custom` are the org's own categories, on top of the built-in ones. */
const categoryIn = (custom: readonly CustomCategoryId[]) => z.enum([...CATEGORIES, ...custom] as readonly Category[]);

/** What a model has to return for one email. Lengths are cut afterwards: a long answer is no reason to ask again. */
export const insightOutputSchema = (custom: readonly CustomCategoryId[] = []) => z.object({
  category: categoryIn(custom),
  priority: z.number().int().min(1).max(4),
  summary: z.string().min(1),
  actionItems: z.array(z.string().min(1)),
  deadlines: z.array(z.object({ what: z.string().min(1), when: z.string().min(1) })),
  needsReply: z.boolean(),
  confidence: z.number().min(0).max(1),
});
export type InsightOutput = z.infer<ReturnType<typeof insightOutputSchema>>;

/** What a local model has to return for mail that could not be sanitized: nothing that could quote the mail. */
export const sortOutputSchema = (custom: readonly CustomCategoryId[] = []) =>
  insightOutputSchema(custom).pick({ category: true, priority: true, needsReply: true, confidence: true });
export type SortOutput = z.infer<ReturnType<typeof sortOutputSchema>>;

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
