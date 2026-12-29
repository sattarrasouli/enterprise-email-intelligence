import { insertNeedsReviewIfPending, withOrg } from "@eei/db";
import { type Job, Worker } from "bullmq";
import { endsInReview, type IngestDeps, ingestMessage, type IngestOutcome } from "./ingest.js";
import type { Logger } from "./log.js";
import { DEFAULT_PREFIX, INGEST_QUEUE, type IngestJob, IngestJobSchema } from "./queues.js";
import { toSafeError } from "./safe-error.js";
import { jobAttributes, traced } from "./tracing.js";

export interface IngestWorkerOptions extends IngestDeps {
  redisUrl: string;
  /** Must match the prefix given to `createQueues`. */
  prefix?: string;
  concurrency: number;
  logger: Logger;
  /** Called for every message that was stored sanitized. Must not throw. */
  onStored?: ((job: IngestJob) => void) | undefined;
}

const JOB = "ingest";

export interface IngestWorker {
  readonly bull: Worker<IngestJob, IngestOutcome>;
  /** Waits for running jobs, unless forced, and for the records of failed ones. Needs the database until then. */
  close(force?: boolean): Promise<void>;
}

/** Runs ingest jobs until closed. Only IDs, outcomes and error codes reach Redis and the log. */
export function startIngestWorker(options: IngestWorkerOptions): IngestWorker {
  const { redisUrl, prefix = DEFAULT_PREFIX, concurrency, logger, onStored, ...deps } = options;

  const worker = new Worker<IngestJob, IngestOutcome>(
    INGEST_QUEUE,
    async (job) => {
      const startedAt = Date.now();
      try {
        const data = IngestJobSchema.parse(job.data);
        const isLast = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
        const outcome = await traced(JOB, jobAttributes(data), async (span) => {
          const result = await ingestMessage(deps, data, { isLast });
          span.setAttribute("eei.outcome", result);
          return result;
        });
        logger.info({ ...data, job: JOB, outcome, ms: Date.now() - startedAt });
        if (outcome === "stored") onStored?.(data);
        return outcome;
      } catch (error) {
        throw toSafeError(error);
      }
    },
    {
      connection: { url: redisUrl },
      prefix,
      concurrency,
      // NER keeps the event loop busy, which delays lock renewal; a lost lock would run the job twice.
      lockDuration: 120_000,
    },
  );

  /** Never rejects. */
  async function onFailed(job: Job<IngestJob> | undefined, error: unknown): Promise<void> {
    // BullMQ's own failures, such as a job that stalled too often, become `internal`.
    const { code } = toSafeError(error);
    const data = IngestJobSchema.safeParse(job?.data).data;
    // Set only when BullMQ will not run the job again.
    const isFinal = job?.finishedOn !== undefined;
    if (isFinal && data && endsInReview(code)) await reviewIfUnfinished(data);
    // Last, so this line means the failure has been dealt with.
    logger.warn({ ...data, job: JOB, outcome: isFinal ? "failed" : "retry", code });
  }

  /** A job can also die after its message was stored or skipped; then there is nothing left to record. */
  async function reviewIfUnfinished(data: IngestJob): Promise<void> {
    const { orgId, mailboxId, messageId } = data;
    try {
      const written = await withOrg(deps.db, orgId, (tx) =>
        insertNeedsReviewIfPending(tx, { mailboxId, messageId, reason: "internal" }),
      );
      if (written) logger.warn({ ...data, job: JOB, outcome: "needs_review" });
    } catch (e) {
      // Still pending, so the next sync queues it again.
      logger.error({ ...data, job: JOB, outcome: "review_error", code: toSafeError(e).code });
    }
  }

  // BullMQ does not wait for event handlers when it closes.
  const handling = new Set<Promise<void>>();
  worker.on("failed", (job, error) => {
    const handled = onFailed(job, error).finally(() => handling.delete(handled));
    handling.add(handled);
  });
  // Without a listener a lost Redis connection crashes the process.
  worker.on("error", (error) => logger.error({ job: JOB, outcome: "worker_error", code: toSafeError(error).code }));

  return {
    bull: worker,
    async close(force) {
      await worker.close(force);
      await Promise.all(handling);
    },
  };
}
