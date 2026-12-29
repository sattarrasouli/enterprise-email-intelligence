import { z } from "zod";

const PROVIDERS = ["deepseek", "ollama", "compat"] as const;

export class ConfigError extends Error {
  readonly keys: readonly string[];
  constructor(keys: readonly string[]) {
    super(`Invalid configuration: ${keys.join(", ")}`);
    this.name = "ConfigError";
    this.keys = keys;
  }
}

const CompatProviderSchema = z.object({
  name: z.string().min(1),
  baseURL: z.string().min(1),
  apiKeyEnv: z.string().min(1).optional(),
  locality: z.enum(["local", "cloud"]),
});
export type CompatProvider = z.infer<typeof CompatProviderSchema>;

/** Shallow check only; deep parsing lives in @eei/llm. */
export const ModelIdSchema = z.string().refine((v) => {
  const i = v.indexOf(":");
  return i > 0 && i < v.length - 1 && (PROVIDERS as readonly string[]).includes(v.slice(0, i));
});

const list = (lower: boolean) =>
  z.string().transform((s) =>
    s
      .split(",")
      .map((x) => (lower ? x.trim().toLowerCase() : x.trim()))
      .filter((x) => x.length > 0),
  );

export const ModelListSchema = list(false).pipe(z.array(ModelIdSchema));

/** base64 of exactly 32 bytes. */
export const MasterKeySchema = z.string().transform((s, ctx) => {
  const buf = Buffer.from(s, "base64");
  if (buf.length !== 32 || buf.toString("base64") !== s.trim()) {
    ctx.addIssue({ code: "custom", message: "invalid" });
    return z.NEVER;
  }
  return buf;
});

const jsonText = z.string().transform((s, ctx) => {
  try {
    return JSON.parse(s) as unknown;
  } catch {
    ctx.addIssue({ code: "custom", message: "invalid" });
    return z.NEVER;
  }
});

/** US dollars per million tokens. */
const PricesSchema = z.record(z.string(), z.object({ input: z.number().nonnegative(), output: z.number().nonnegative() }));
export type Prices = z.infer<typeof PricesSchema>;

const EnvSchema = z.object({
  LLM_SANITIZE: ModelIdSchema,
  LLM_ANALYZE: ModelIdSchema.optional(),
  LLM_DRAFT: ModelIdSchema.optional(),
  LLM_CHOICES: ModelListSchema.default([]),
  OLLAMA_BASE_URL: z.string().min(1).default("http://localhost:11434"),
  DEEPSEEK_API_KEY: z.string().min(1).optional(),
  COMPAT_PROVIDERS: jsonText.pipe(z.array(CompatProviderSchema)).default([]),
  LLM_PRICES: jsonText.pipe(PricesSchema).default({}),
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
  VAULT_MASTER_KEY: MasterKeySchema,
  PII_LEVEL: z.enum(["standard", "strict"]).default("standard"),
  PII_DETECTOR_TIMEOUT_MS: z.coerce.number().int().positive().default(20000),
  PII_DEFAULT_PHONE_COUNTRY: z.string().min(1).default("IT"),
  ORG_DOMAINS: list(true).default([]),
  PII_ALLOWLIST: list(false).default([]),
});

export interface AppConfig {
  llm: {
    sanitize: string;
    /** Without it, mail is sanitized and stored but not analyzed. */
    analyze?: string;
    /** Without it, no replies are drafted. */
    draft?: string;
    /** What admins may choose instead of the two above, in the dashboard. */
    choices: string[];
    prices: Prices;
    /** For one task, including its second attempt. */
    timeoutMs: number;
  };
  ollama: { baseURL: string };
  deepseek?: { apiKey: string };
  compat: CompatProvider[];
  vault: { masterKey: Buffer };
  pii: {
    level: "standard" | "strict";
    detectorTimeoutMs: number;
    defaultPhoneCountry: string;
    orgDomains: string[];
    allowlist: string[];
  };
}

/**
 * Validates env into AppConfig. Throws ConfigError listing invalid env var
 * names only; values (which may be secrets) never appear in the message.
 */
export function loadConfig(env: Record<string, string | undefined>): AppConfig {
  const cleaned: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && v !== "") cleaned[k] = v;

  const parsed = EnvSchema.safeParse(cleaned);
  if (!parsed.success) {
    const keys = new Set<string>();
    for (const issue of parsed.error.issues) keys.add(String(issue.path[0] ?? "env"));
    throw new ConfigError([...keys]);
  }
  const e = parsed.data;
  const usesDeepseek = [e.LLM_SANITIZE, e.LLM_ANALYZE, e.LLM_DRAFT, ...e.LLM_CHOICES].some((m) =>
    m?.startsWith("deepseek:"),
  );
  if (usesDeepseek && !e.DEEPSEEK_API_KEY) throw new ConfigError(["DEEPSEEK_API_KEY"]);
  // Which stages run is decided at the start, by the server's own setting.
  if (e.LLM_CHOICES.length > 0 && !e.LLM_ANALYZE) throw new ConfigError(["LLM_ANALYZE"]);

  return {
    llm: {
      sanitize: e.LLM_SANITIZE,
      ...(e.LLM_ANALYZE !== undefined && { analyze: e.LLM_ANALYZE }),
      ...(e.LLM_DRAFT !== undefined && { draft: e.LLM_DRAFT }),
      choices: e.LLM_CHOICES,
      prices: e.LLM_PRICES,
      timeoutMs: e.LLM_TIMEOUT_MS,
    },
    ollama: { baseURL: e.OLLAMA_BASE_URL },
    ...(e.DEEPSEEK_API_KEY !== undefined && { deepseek: { apiKey: e.DEEPSEEK_API_KEY } }),
    compat: e.COMPAT_PROVIDERS,
    vault: { masterKey: e.VAULT_MASTER_KEY },
    pii: {
      level: e.PII_LEVEL,
      detectorTimeoutMs: e.PII_DETECTOR_TIMEOUT_MS,
      defaultPhoneCountry: e.PII_DEFAULT_PHONE_COUNTRY,
      orgDomains: e.ORG_DOMAINS,
      allowlist: e.PII_ALLOWLIST,
    },
  };
}
