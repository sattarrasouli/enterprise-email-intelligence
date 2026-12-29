import { type Job, Worker } from "bullmq";
import type { Logger } from "./log.js";
import { IngestJobSchema, type MessageJob } from "./queues.js";
import { toSafeError } from "./safe-error.js";
import { jobAttributes, traced } from "./tracing.js";

export interface MessageWorkerOptions<Outcome extends string> {
  queueName: string;
  redisUrl: string;
  /** Must match the prefix given to `createQueues`. */
  prefix: string;
  concurrency: number;
  logger: Logger;
  /** Finds out itself whether there is anything to do. What stays undone is queued again after the next sync. */
  run(job: MessageJob): Promise<Outcome>;
  /** Called after every job that did not fail. Must not throw. */
  onDone?: ((job: MessageJob, outcome: Outcome) => void) | undefined;
}

/** Runs one stage on stored messages until closed. Only IDs, outcomes and error codes reach Redis and the log. */
export function startMessageWorker<Outcome extends string>(o: MessageWorkerOptions<Outcome>): Worker<MessageJob, Outcome> {
  const { queueName, logger } = o;
  const worker = new Worker<MessageJob, Outcome>(
    queueName,
    async (job) => {
      const startedAt = Date.now();
      try {
        const data = IngestJobSchema.parse(job.data);
        const outcome = await traced(queueName, jobAttributes(data), async (span) => {
          const result = await o.run(data);
          span.setAttribute("eei.outcome", result);
          return result;
        });
        logger.info({ ...data, job: queueName, outcome, ms: Date.now() - startedAt });
        o.onDone?.(data, outcome);
        return outcome;
      } catch (error) {
        throw toSafeError(error);
      }
    },
    {
      connection: { url: o.redisUrl },
      prefix: o.prefix,
      concurrency: o.concurrency,
      // As for ingest, which shares this process: NER delays lock renewal.
      lockDuration: 120_000,
    },
  );
  worker.on("failed", (job: Job<MessageJob> | undefined, error) => {
    const data = IngestJobSchema.safeParse(job?.data).data;
    logger.warn({
      ...data,
      job: queueName,
      outcome: job?.finishedOn === undefined ? "retry" : "failed",
      code: toSafeError(error).code,
    });
  });
  // Without a listener a lost Redis connection crashes the process.
  worker.on("error", (error) => logger.error({ job: queueName, outcome: "worker_error", code: toSafeError(error).code }));
  return worker;
}
