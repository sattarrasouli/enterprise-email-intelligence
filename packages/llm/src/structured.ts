import { generateText, Output, NoObjectGeneratedError, TypeValidationError, JSONParseError } from "ai";
import type { z } from "zod";
import type { SanitizedText } from "@eei/core";
import type { LocalModel, ResolvedModel } from "./locality.js";

/** Never carries model output or prompt text. */
export class StructuredOutputError extends Error {
  constructor(modelId: string) {
    super(`Model ${modelId} did not return valid structured output`);
    this.name = "StructuredOutputError";
  }
}

const isSchemaFailure = (e: unknown): boolean =>
  NoObjectGeneratedError.isInstance(e) || TypeValidationError.isInstance(e) || JSONParseError.isInstance(e);

async function generate<T>(
  m: ResolvedModel,
  schema: z.ZodType<T>,
  system: string,
  prompt: string,
  signal?: AbortSignal,
): Promise<T> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { output } = await generateText({
        model: m.model,
        system,
        prompt,
        output: Output.object({ schema }),
        ...(signal ? { abortSignal: signal } : {}),
      });
      return output;
    } catch (e) {
      if (!isSchemaFailure(e)) throw e;
    }
  }
  throw new StructuredOutputError(m.id);
}

/** Raw text allowed: local models only. */
export function generateLocal<T>(
  m: LocalModel,
  schema: z.ZodType<T>,
  system: string,
  prompt: string,
  signal?: AbortSignal,
): Promise<T> {
  return generate(m, schema, system, prompt, signal);
}

/** Any model, but the prompt must be sanitized. */
export function generateSafe<T>(
  m: ResolvedModel,
  schema: z.ZodType<T>,
  system: string,
  prompt: SanitizedText,
  signal?: AbortSignal,
): Promise<T> {
  return generate(m, schema, system, prompt, signal);
}
