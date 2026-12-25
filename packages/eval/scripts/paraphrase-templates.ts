/**
 * Asks a LOCAL Ollama model for paraphrases of corpus templates (slot markers only, never filled data).
 * Rewrites whose {{SLOT}} multiset differs from the original are rejected. Accepted variants are printed
 * as TypeScript for human review; nothing is written to disk.
 *
 *   tsx scripts/paraphrase-templates.ts --lang en --n 2 --model ollama:qwen2.5:7b [--limit 5] [--ollama-url http://localhost:11434]
 */
import { parseArgs } from "node:util";
import type { AppConfig } from "@eei/core";
import { createRegistry, generateLocal } from "@eei/llm";
import { z } from "zod";
import { acceptRewrite, formatVariants } from "../src/corpus/paraphrase.js";
import type { EmailTemplate } from "../src/corpus/schema.js";
import { enBaseTemplates } from "../src/corpus/templates/en.js";
import { itBaseTemplates } from "../src/corpus/templates/it.js";

const ArgsSchema = z.object({
  lang: z.enum(["en", "it"]),
  n: z.coerce.number().int().min(1).max(10),
  model: z.string().min(1),
  limit: z.coerce.number().int().min(1).optional(),
  "ollama-url": z.string().url().default("http://localhost:11434"),
});

const RewriteSchema = z.object({
  rewrites: z.array(z.object({ subject: z.string(), body: z.string() })),
});

const SYSTEM = (lang: string, n: number) =>
  `You rewrite email templates in ${lang === "en" ? "natural English" : "natural Italian"}. ` +
  `Return ${n} different rewrites. Keep every {{SLOT}} marker exactly as written, the same number of times; ` +
  `never add, remove, rename or translate markers. Keep the greeting by first name, keep newlines, ` +
  `do not invent personal data, and keep each marker grammatically natural in its sentence.`;

function fail(msg: string): never {
  console.error(`error: ${msg}`);
  process.exit(1);
}

async function ollamaReachable(baseURL: string): Promise<boolean> {
  try {
    const res = await fetch(`${baseURL.replace(/\/+$/, "")}/api/tags`, { signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      lang: { type: "string" },
      n: { type: "string", default: "2" },
      model: { type: "string" },
      limit: { type: "string" },
      "ollama-url": { type: "string" },
    },
  });
  const parsed = ArgsSchema.safeParse(values);
  if (!parsed.success) fail(`invalid arguments (${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}); need --lang en|it, --model ollama:<model>`);
  const args = parsed.data;

  if (!(await ollamaReachable(args["ollama-url"]))) {
    fail(`Ollama is not reachable at ${args["ollama-url"]}. Install and start Ollama, pull the model, then retry. No files were written.`);
  }

  const config: AppConfig = {
    llm: { sanitize: args.model },
    ollama: { baseURL: args["ollama-url"] },
    compat: [],
    vault: { masterKey: Buffer.alloc(32) },
    pii: { level: "standard", detectorTimeoutMs: 20000, defaultPhoneCountry: "IT", orgDomains: [], allowlist: [] },
  };
  let model;
  try {
    model = createRegistry(config).resolveLocal(args.model);
  } catch {
    fail("the model must be a local one, e.g. ollama:qwen2.5:7b");
  }

  const base = args.lang === "en" ? enBaseTemplates : itBaseTemplates;
  const accepted: EmailTemplate[] = [];
  let rejected = 0;
  for (const original of base.slice(0, args.limit ?? base.length)) {
    const prompt = JSON.stringify({ subject: original.subject, body: original.body });
    try {
      const { rewrites } = await generateLocal(model, RewriteSchema, SYSTEM(args.lang, args.n), prompt);
      for (const r of rewrites.slice(0, args.n)) {
        if (acceptRewrite(original, r)) accepted.push(r);
        else rejected++;
      }
    } catch {
      rejected += args.n;
    }
  }
  console.error(`accepted ${accepted.length}, rejected ${rejected}. Review before pasting; nothing was written.`);
  console.log(formatVariants(`${args.lang}Variants`, accepted));
}

await main();
