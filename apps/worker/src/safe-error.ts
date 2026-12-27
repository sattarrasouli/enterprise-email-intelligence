import { ConnectorError, type ConnectorErrorCode } from "@eei/connectors";
import { DbError } from "@eei/db";
import { StructuredOutputError } from "@eei/llm";
import type { SanitizeResult } from "@eei/pii";

type SanitizeReason = Extract<SanitizeResult, { ok: false }>["reason"];
export type SafeErrorCode = ConnectorErrorCode | SanitizeReason | "db_error" | "llm_failed" | "llm_invalid_output" | "llm_refused" | "internal";

// A record, so a code added to ConnectorError cannot be forgotten here.
const CONNECTOR_CODES: Record<ConnectorErrorCode, true> = {
  parse_failed: true,
  fetch_failed: true,
  rate_limited: true,
  not_found: true,
  history_expired: true,
  auth_revoked: true,
};

/** The only error that may leave a job: BullMQ writes the message and stack of a failure to Redis. */
export class SafeError extends Error {
  readonly code: SafeErrorCode;

  constructor(code: SafeErrorCode) {
    super(code);
    this.name = "SafeError";
    this.code = code;
    this.stack = `SafeError: ${code}`;
  }
}

/** Keeps a known code and nothing else: any other error may quote mail content or secrets. */
export function toSafeError(e: unknown): SafeError {
  if (e instanceof SafeError) return e;
  if (e instanceof ConnectorError && Object.hasOwn(CONNECTOR_CODES, e.code)) return new SafeError(e.code);
  if (e instanceof StructuredOutputError) return new SafeError("llm_invalid_output");
  return new SafeError(e instanceof DbError ? "db_error" : "internal");
}
