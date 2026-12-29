import { z } from "zod";
import { CATEGORY_NAMES, CustomCategoryIdSchema } from "./insight.js";

const timeZone = z.string().refine((zone) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}, "unknown time zone");

const line = (max: number) => z.string().trim().max(max).regex(/^[^\p{Cc}]*$/u);

/** Names the app already uses for categories and other labels. */
const TAKEN = [...Object.values(CATEGORY_NAMES), "Today", "This week", "Needs reply", "Needs review"];

export const CustomCategorySchema = z.object({
  /** Stays the same when the name changes, so that sorted mail keeps its category. */
  id: CustomCategoryIdSchema,
  /** Also the name of the Gmail label. */
  name: line(40).min(1).regex(/^[^/]+$/),
  /** Tells the model what belongs here. */
  description: line(200).default(""),
});
export type CustomCategory = z.infer<typeof CustomCategorySchema>;

const isDistinct = (values: string[]) => new Set(values.map((v) => v.toLowerCase())).size === values.length;

/** Chosen by the org's admins. Every field has a default, so an empty object is valid. */
export const OrgSettingsSchema = z.object({
  /** Label analyzed mail in Gmail. */
  labels: z.boolean().default(true),
  /** Gmail shows labels as `<prefix>/<name>`. */
  labelPrefix: z.string().trim().min(1).max(40).regex(/^[^/]+$/).default("EEI"),
  /** Put a drafted reply next to mail that needs one. Nothing is ever sent. */
  drafts: z.boolean().default(true),
  /** Days after a thread's last activity until its real values are deleted. */
  vaultRetentionDays: z.number().int().min(1).max(3650).default(30),
  /** On top of the built-in ones. */
  categories: z
    .array(CustomCategorySchema)
    .max(20)
    .refine((list) => isDistinct(list.map((c) => c.id)) && isDistinct([...TAKEN, ...list.map((c) => c.name)]), "duplicate")
    .default([]),
  /** IDs from the server's `LLM_CHOICES`; null is the server's own setting. */
  models: z
    .object({ analyze: z.string().max(200).nullable().default(null), draft: z.string().max(200).nullable().default(null) })
    .prefault({}),
});
export type OrgSettings = z.infer<typeof OrgSettingsSchema>;

/** Chosen by the owner of a mailbox. */
export const MailboxSettingsSchema = z.object({
  digest: z.boolean().default(true),
  /** Local time in `timeZone`. */
  digestTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).default("07:30"),
  timeZone: timeZone.default("Europe/Rome"),
  language: z.enum(["en", "it"]).default("en"),
});
export type MailboxSettings = z.infer<typeof MailboxSettingsSchema>;
