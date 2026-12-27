import type { AppConfig } from "@eei/core";
import { type Db, insertModelRun, type ModelOutcome, type ModelTask, withOrg } from "@eei/db";
import { isRefusal, type ResolvedModel, type TaskOptions } from "@eei/llm";
import { SafeError, toSafeError } from "./safe-error.js";

export interface ModelTaskDeps {
  db: Db;
  prices: AppConfig["llm"]["prices"];
  timeoutMs: number;
}

export interface ModelTaskKey {
  orgId: string;
  mailboxId: string;
  /** Our own ID of the message, not Gmail's. */
  messageId?: string;
  task: ModelTask;
}

/**
 * Runs one task on a model and records what it cost, whether it worked or not. Rejects only with
 * `llm_invalid_output`, `llm_refused`, `llm_failed` or `db_error`: provider errors can quote the prompt.
 */
export async function runModelTask<T>(
  deps: ModelTaskDeps,
  key: ModelTaskKey,
  model: ResolvedModel,
  task: (options: TaskOptions) => Promise<T>,
): Promise<T> {
  const { orgId, ...run } = key;
  const usage = { inputTokens: 0, outputTokens: 0 };
  const startedAt = Date.now();

  const record = async (outcome: ModelOutcome) => {
    const price = Object.hasOwn(deps.prices, model.id) ? deps.prices[model.id] : undefined;
    const costUsd = price
      ? (usage.inputTokens * price.input + usage.outputTokens * price.output) / 1_000_000
      : null;
    await withOrg(deps.db, orgId, (tx) =>
      insertModelRun(tx, { ...run, ...usage, model: model.id, costUsd, latencyMs: Date.now() - startedAt, outcome }),
    );
  };

  let result: T;
  try {
    result = await task({
      signal: AbortSignal.timeout(deps.timeoutMs),
      onUsage: ({ inputTokens, outputTokens }) => {
        usage.inputTokens += inputTokens;
        usage.outputTokens += outputTokens;
      },
    });
  } catch (error) {
    const invalid = toSafeError(error).code === "llm_invalid_output";
    await record(invalid ? "invalid_output" : "failed").catch((e: unknown) => {
      throw toSafeError(e);
    });
    throw new SafeError(invalid ? "llm_invalid_output" : isRefusal(error) ? "llm_refused" : "llm_failed");
  }
  await record("ok");
  return result;
}
