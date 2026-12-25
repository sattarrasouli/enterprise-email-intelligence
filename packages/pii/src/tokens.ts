import { ENTITY_TYPES, type EntityType } from "@eei/core";
import { z } from "zod";

const entrySchema = z.object({
  token: z.string().regex(/^\[[A-Z_]+_[1-9]\d*\]$/),
  type: z.enum(ENTITY_TYPES),
  value: z.string(),
});
const stateSchema = z.object({ entries: z.array(entrySchema) });

export type TokenEntry = z.infer<typeof entrySchema>;

function normalize(value: string): string {
  return value.normalize("NFC").trim().replace(/\s+/gu, " ").toLowerCase();
}

/** Thread-consistent placeholders: the same (type, value) always maps to the same `[TYPE_N]`. */
export class ThreadTokens {
  readonly #byKey = new Map<string, TokenEntry>();
  readonly #counters = new Map<EntityType, number>();

  tokenFor(type: EntityType, value: string): string {
    const key = `${type}\u0000${normalize(value)}`;
    const existing = this.#byKey.get(key);
    if (existing) return existing.token;
    const n = (this.#counters.get(type) ?? 0) + 1;
    this.#counters.set(type, n);
    const entry = { token: `[${type}_${n}]`, type, value };
    this.#byKey.set(key, entry);
    return entry.token;
  }

  entries(): TokenEntry[] {
    return [...this.#byKey.values()].map((e) => ({ ...e }));
  }

  toJSON(): { entries: TokenEntry[] } {
    return { entries: this.entries() };
  }

  static fromJSON(j: unknown): ThreadTokens {
    const parsed = stateSchema.safeParse(j);
    if (!parsed.success) throw new Error(`invalid ThreadTokens state: ${parsed.error.issues.length} issue(s)`);
    const tokens = new ThreadTokens();
    for (const e of parsed.data.entries) {
      const key = `${e.type}\u0000${normalize(e.value)}`;
      const n = (tokens.#counters.get(e.type) ?? 0) + 1;
      if (tokens.#byKey.has(key) || e.token !== `[${e.type}_${n}]`) {
        throw new Error("invalid ThreadTokens state: inconsistent entries");
      }
      tokens.#counters.set(e.type, n);
      tokens.#byKey.set(key, { ...e });
    }
    return tokens;
  }
}
