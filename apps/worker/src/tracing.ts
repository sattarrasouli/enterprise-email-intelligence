import { type Attributes, type Span, SpanStatusCode, trace } from "@opentelemetry/api";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { BatchSpanProcessor, NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import { toSafeError } from "./safe-error.js";

/**
 * Sends spans to `OTEL_EXPORTER_OTLP_ENDPOINT`, for example a Langfuse server. Like the log they hold IDs, codes
 * and counts, never text of a mail, a prompt or an answer.
 */
export function startTracing(): { stop(): Promise<void> } {
  const provider = new NodeTracerProvider({
    resource: resourceFromAttributes({ "service.name": "email-intelligence-worker" }),
    spanProcessors: [new BatchSpanProcessor(new OTLPTraceExporter())],
  });
  provider.register();
  return {
    // A tracing server that is away must not keep the worker from ending.
    stop: () => provider.shutdown().catch(() => {}),
  };
}

/** Runs `work` in a span. Without `startTracing` this does nothing else. */
export function traced<T>(name: string, attributes: Attributes, work: (span: Span) => Promise<T>): Promise<T> {
  return trace.getTracer("eei-worker").startActiveSpan(name, { attributes }, async (span) => {
    try {
      return await work(span);
    } catch (error) {
      // Not `recordException`: messages of unknown errors can quote mail.
      span.setStatus({ code: SpanStatusCode.ERROR, message: toSafeError(error).code });
      throw error;
    } finally {
      span.end();
    }
  });
}

export const jobAttributes = (job: { orgId: string; mailboxId: string; messageId: string }): Attributes => ({
  "eei.org_id": job.orgId, "eei.mailbox_id": job.mailboxId, "eei.message_id": job.messageId,
});
