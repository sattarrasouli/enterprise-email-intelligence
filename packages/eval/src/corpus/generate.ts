import { ENTITY_TYPES, RawEmailSchema, type EntityType } from "@eei/core";
import { z } from "zod";
import { emailFor, fillDobPhrase, fillEntity, fillEvent, person, type Person } from "./fillers.js";
import { makeRng, type Rng } from "./rng.js";
import type { CorpusEmail, EmailTemplate, GoldSpan, Lang } from "./schema.js";
import { enTemplates } from "./templates/en.js";
import { itTemplates } from "./templates/it.js";

const OptionsSchema = z.object({
  seed: z.number().int(),
  perLang: z.number().int().min(0).max(100_000),
  langs: z.array(z.enum(["en", "it"])),
});

const TEMPLATES: Record<Lang, EmailTemplate[]> = { en: enTemplates, it: itTemplates };
const SLOT_RE = /\{\{([A-Z_]+)\}\}/g;
const ENTITY_SET = new Set<string>(ENTITY_TYPES);
/** Slots filled outside the plain per-type fillers: header values, first names, implicit events, phrases. */
const EXTRA_SLOTS = [
  "FROM_NAME", "TO_NAME", "FROM_EMAIL", "TO_EMAIL", "FROM_FIRST", "TO_FIRST", "FIRST",
  "HEALTH_EVENT", "RELIGION_EVENT", "DOB_PHRASE", "AGE_PHRASE",
] as const;
/** Every slot name a template may use. */
export const ALLOWED_SLOTS: ReadonlySet<string> = new Set<string>([...ENTITY_TYPES, ...EXTRA_SLOTS]);

/** Slot names used by a template, in order of appearance. */
export function templateSlots(t: EmailTemplate): string[] {
  return [...`${t.subject}\n${t.body}`.matchAll(SLOT_RE)].map((m) => m[1] ?? "");
}

type Header = { from: Person; to: Person; fromEmail: string; toEmail: string };

function slotValue(slot: string, rng: Rng, lang: Lang, h: Header): { value: string; type: EntityType } {
  switch (slot) {
    case "FROM_NAME": return { value: h.from.full, type: "PERSON" };
    case "TO_NAME": return { value: h.to.full, type: "PERSON" };
    case "FROM_EMAIL": return { value: h.fromEmail, type: "EMAIL" };
    case "TO_EMAIL": return { value: h.toEmail, type: "EMAIL" };
    case "FROM_FIRST": return { value: h.from.first, type: "PERSON" };
    case "TO_FIRST": return { value: h.to.first, type: "PERSON" };
    case "FIRST": return { value: person(rng, lang).first, type: "PERSON" };
    case "HEALTH_EVENT": return { value: fillEvent(rng, lang, "HEALTH_EVENT"), type: "HEALTH" };
    case "RELIGION_EVENT": return { value: fillEvent(rng, lang, "RELIGION_EVENT"), type: "RELIGION" };
    case "DOB_PHRASE": return { value: fillDobPhrase(rng, lang), type: "DATE_OF_BIRTH" };
    case "AGE_PHRASE": return { value: fillEntity(rng, lang, "AGE"), type: "AGE" };
    default:
      if (!ENTITY_SET.has(slot)) throw new Error(`unknown template slot: ${slot}`);
      return { value: fillEntity(rng, lang, slot as EntityType), type: slot as EntityType };
  }
}

function fill(template: string, field: GoldSpan["field"], rng: Rng, lang: Lang, h: Header) {
  let out = "";
  let last = 0;
  const gold: GoldSpan[] = [];
  const values: string[] = [];
  for (const m of template.matchAll(SLOT_RE)) {
    out += template.slice(last, m.index);
    const { value, type } = slotValue(m[1] ?? "", rng, lang, h);
    gold.push({ field, start: out.length, end: out.length + value.length, type });
    out += value;
    values.push(value);
    last = m.index + m[0].length;
  }
  return { text: out + template.slice(last), gold, values };
}

function shuffled<T>(items: readonly T[], rng: Rng): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    [a[i], a[j]] = [a[j] as T, a[i] as T];
  }
  return a;
}

/**
 * Seeded shuffle, then templates that add a not-yet-covered entity type are moved to the front,
 * so even a small perLang exercises every type. The result is a permutation of the input.
 */
export function orderTemplates(templates: readonly EmailTemplate[], rng: Rng): EmailTemplate[] {
  const pool = shuffled(templates, rng);
  const covered = new Set<string>();
  const front: EmailTemplate[] = [];
  for (;;) {
    const i = pool.findIndex((t) => templateSlots(t).some((s) => !covered.has(s)));
    if (i < 0) break;
    const [t] = pool.splice(i, 1);
    if (!t) break;
    templateSlots(t).forEach((s) => covered.add(s));
    front.push(t);
  }
  return [...front, ...pool];
}

export type GenerateOptions = { seed: number; perLang: number; langs: Lang[] };

/** One email from one template, with everybody and everything in it invented. */
export function fillTemplate(
  template: EmailTemplate,
  { rng, lang, seed, id }: { rng: Rng; lang: Lang; seed: number; id: string },
): { email: CorpusEmail; values: string[] } {
  const from = person(rng, lang);
  const to = person(rng, lang);
  const h: Header = { from, to, fromEmail: emailFor(rng, from), toEmail: emailFor(rng, to) };
  const subject = fill(template.subject, "subject", rng, lang, h);
  const body = fill(template.body, "body", rng, lang, h);
  const receivedAt = new Date(Date.UTC(2025, 0, 1) + rng.int(0, 365 * 86_400) * 1000).toISOString();
  const raw = RawEmailSchema.parse({
    mailboxId: `mbx-${seed}`,
    messageId: `<${id}@mail-demo.example>`,
    threadId: `thr-${id}`,
    from: { name: from.full, email: h.fromEmail },
    to: [{ name: to.full, email: h.toEmail }],
    cc: [],
    subject: subject.text,
    text: body.text,
    receivedAt,
    labels: ["INBOX"],
  });
  return {
    email: { id, lang, raw, gold: [...subject.gold, ...body.gold] },
    values: [...subject.values, ...body.values],
  };
}

/** Same as generateCorpus, but also returns the filled value of every gold span (aligned with `gold`). */
export function generateCorpusDetailed(opts: GenerateOptions): { email: CorpusEmail; values: string[] }[] {
  const o = OptionsSchema.parse(opts);
  const rng = makeRng(o.seed);
  const out: { email: CorpusEmail; values: string[] }[] = [];
  for (const lang of o.langs) {
    const templates = orderTemplates(TEMPLATES[lang], rng);
    for (let i = 0; i < o.perLang; i++) {
      const template = templates[i % templates.length];
      if (!template) throw new Error("no templates");
      out.push(fillTemplate(template, { rng, lang, seed: o.seed, id: `${lang}-${o.seed}-${i}` }));
    }
  }
  return out;
}

export function generateCorpus(opts: GenerateOptions): CorpusEmail[] {
  return generateCorpusDetailed(opts).map((x) => x.email);
}
