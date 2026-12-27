import { z } from "zod";

const timeZone = z.string().refine((zone) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}, "unknown time zone");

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
