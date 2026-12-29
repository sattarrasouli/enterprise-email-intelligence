import { APICallError, extractJsonMiddleware, generateText, Output, NoObjectGeneratedError, TypeValidationError, JSONParseError, wrapLanguageModel } from "ai";
import { z } from "zod";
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

/** True when the provider refused this very request, so sending it again cannot help. */
export function isRefusal(e: unknown): boolean {
  return APICallError.isInstance(e) && e.statusCode !== undefined && [400, 413, 422].includes(e.statusCode);
}

/** What one task cost, summed over its attempts. */
export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

/** Called after every attempt that got an answer, valid or not: both are paid for. */
export type OnUsage = (usage: Usage) => void;

async function generate<T>(
  m: ResolvedModel,
  schema: z.ZodType<T>,
  system: string,
  prompt: string,
  signal?: AbortSignal,
  onUsage?: OnUsage,
): Promise<T> {
  const report = (usage: { inputTokens: number | undefined; outputTokens: number | undefined } | undefined) =>
    onUsage?.({ inputTokens: usage?.inputTokens ?? 0, outputTokens: usage?.outputTokens ?? 0 });
  // Not every provider passes the schema on, so the prompt always holds it. Small models often put the
  // answer in a code block, which the middleware takes off.
  const instructions = `${system}\n\nAnswer with one JSON object and nothing else. It must match this JSON schema:\n${JSON.stringify(z.toJSONSchema(schema))}`;
  const model =
    typeof m.model === "string" || m.model.specificationVersion !== "v4"
      ? m.model
      : wrapLanguageModel({ model: m.model, middleware: extractJsonMiddleware() });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { output, usage } = await generateText({
        model,
        system: instructions,
        prompt,
        output: Output.object({ schema }),
        ...(signal ? { abortSignal: signal } : {}),
      });
      report(usage);
      return output;
    } catch (e) {
      if (!isSchemaFailure(e)) throw e;
      if (NoObjectGeneratedError.isInstance(e)) report(e.usage);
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
  onUsage?: OnUsage,
): Promise<T> {
  return generate(m, schema, system, prompt, signal, onUsage);
}

/** Any model, but the prompt must be sanitized. */
export function generateSafe<T>(
  m: ResolvedModel,
  schema: z.ZodType<T>,
  system: string,
  prompt: SanitizedText,
  signal?: AbortSignal,
  onUsage?: OnUsage,
): Promise<T> {
  return generate(m, schema, system, prompt, signal, onUsage);
}
