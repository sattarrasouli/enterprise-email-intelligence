import { ConfigError, MasterKeySchema, ModelIdSchema, ModelListSchema } from "@eei/core";
import { z } from "zod";

export interface ApiConfig {
  databaseUrl: string;
  masterKey: Buffer;
  google: { clientId: string; clientSecret: string };
  /** Where people open the dashboard, without a path. */
  webOrigin: string;
  host: string;
  port: number;
  /** Must match the worker: decides what a connecting owner is asked for. */
  gmailActions: boolean;
  /** The worker's settings, to show and to choose from. */
  models: { analyze: string | null; draft: string | null; choices: string[] };
}

const EnvSchema = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  VAULT_MASTER_KEY: MasterKeySchema,
  GOOGLE_CLIENT_ID: z.string(),
  GOOGLE_CLIENT_SECRET: z.string(),
  WEB_URL: z.url({ protocol: /^https?$/ }).default("http://localhost:3000"),
  API_HOST: z.string().default("127.0.0.1"),
  API_PORT: z.coerce.number().int().min(0).max(65535).default(4000),
  GMAIL_ACTIONS: z.enum(["on", "off"]).default("off"),
  LLM_ANALYZE: ModelIdSchema.optional(),
  LLM_DRAFT: ModelIdSchema.optional(),
  LLM_CHOICES: ModelListSchema.default([]),
});

/** Throws a ConfigError naming every invalid variable; values never appear in it. */
export function loadApiConfig(env: Record<string, string | undefined>): ApiConfig {
  // An empty variable counts as unset.
  const parsed = EnvSchema.safeParse(Object.fromEntries(Object.entries(env).filter(([, value]) => value)));
  if (!parsed.success) throw new ConfigError([...new Set(parsed.error.issues.map((issue) => String(issue.path[0])))]);
  const e = parsed.data;
  return {
    databaseUrl: e.DATABASE_URL,
    masterKey: e.VAULT_MASTER_KEY,
    google: { clientId: e.GOOGLE_CLIENT_ID, clientSecret: e.GOOGLE_CLIENT_SECRET },
    webOrigin: new URL(e.WEB_URL).origin,
    host: e.API_HOST,
    port: e.API_PORT,
    gmailActions: e.GMAIL_ACTIONS === "on",
    models: { analyze: e.LLM_ANALYZE ?? null, draft: e.LLM_DRAFT ?? null, choices: e.LLM_CHOICES },
  };
}
