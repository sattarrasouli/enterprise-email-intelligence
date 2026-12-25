import type { EntityType, RawEmail } from "@eei/core";

export type Lang = "en" | "it";

export type GoldSpan = { field: "subject" | "body"; start: number; end: number; type: EntityType };

export type CorpusEmail = { id: string; lang: Lang; raw: RawEmail; gold: GoldSpan[] };

/** `{{SLOT}}` markers: any EntityType, AGE_PHRASE, or the header slots FROM_NAME/TO_NAME/FROM_EMAIL/TO_EMAIL. */
export type EmailTemplate = { subject: string; body: string };

/** Build a template; body lines are joined with newlines. */
export function tpl(subject: string, ...lines: string[]): EmailTemplate {
  return { subject, body: lines.join("\n") };
}
