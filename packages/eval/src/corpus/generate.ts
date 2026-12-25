import { ENTITY_TYPES, RawEmailSchema, type EntityType } from "@eei/core";
import { z } from "zod";
import { emailFor, fillEntity, person, type Person } from "./fillers.js";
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
  for (const m of template.matchAll(SLOT_RE)) {
    out += template.slice(last, m.index);
    const { value, type } = slotValue(m[1] ?? "", rng, lang, h);
    gold.push({ field, start: out.length, end: out.length + value.length, type });
    out += value;
    last = m.index + m[0].length;
  }
  return { text: out + template.slice(last), gold };
}

export function generateCorpus(opts: { seed: number; perLang: number; langs: Lang[] }): CorpusEmail[] {
  const o = OptionsSchema.parse(opts);
  const rng = makeRng(o.seed);
  const out: CorpusEmail[] = [];
  for (const lang of o.langs) {
    const templates = TEMPLATES[lang];
    for (let i = 0; i < o.perLang; i++) {
      const template = templates[i % templates.length];
      if (!template) throw new Error("no templates");
      const from = person(rng, lang);
      const to = person(rng, lang);
      const h: Header = { from, to, fromEmail: emailFor(rng, from), toEmail: emailFor(rng, to) };
      const subject = fill(template.subject, "subject", rng, lang, h);
      const body = fill(template.body, "body", rng, lang, h);
      const id = `${lang}-${o.seed}-${i}`;
      const receivedAt = new Date(Date.UTC(2025, 0, 1) + rng.int(0, 365 * 86_400) * 1000).toISOString();
      const raw = RawEmailSchema.parse({
        mailboxId: `mbx-${o.seed}`,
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
      out.push({ id, lang, raw, gold: [...subject.gold, ...body.gold] });
    }
  }
  return out;
}
