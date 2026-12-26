import { z } from "zod";
import { ConnectorError, type ConnectorErrorCode } from "../errors.js";

/** What a Gmail 404 means depends on the call that got it. */
export type NotFoundCode = Extract<
  ConnectorErrorCode,
  "not_found" | "history_expired" | "fetch_failed"
>;

const RATE_REASONS = new Set([
  "rateLimitExceeded",
  "userRateLimitExceeded",
  "quotaExceeded",
  "dailyLimitExceeded",
]);
/** The grant lacks the scope, so only connecting the mailbox again helps. */
const PERMISSION_REASONS = new Set(["insufficientPermissions", "ACCESS_TOKEN_SCOPE_INSUFFICIENT"]);

const FailedResponseSchema = z.object({
  response: z.object({ status: z.number(), data: z.unknown() }),
});
const OAuthBodySchema = z.object({ error: z.string() });
const ReasonsSchema = z
  .array(z.object({ reason: z.string().optional().catch(undefined) }))
  .catch([]);
const ApiBodySchema = z.object({
  error: z.object({ errors: ReasonsSchema, details: ReasonsSchema }),
});

function readResponse(error: unknown): { status?: number; data?: unknown } {
  const parsed = FailedResponseSchema.safeParse(error);
  return parsed.success ? parsed.data.response : {};
}

const isInvalidGrant = (data: unknown): boolean =>
  OAuthBodySchema.safeParse(data).data?.error === "invalid_grant";

function forbiddenCode(data: unknown): ConnectorErrorCode {
  const body = ApiBodySchema.safeParse(data).data?.error;
  const reasons = [...(body?.errors ?? []), ...(body?.details ?? [])].map((r) => r.reason ?? "");
  if (reasons.some((r) => RATE_REASONS.has(r))) return "rate_limited";
  if (reasons.some((r) => PERMISSION_REASONS.has(r))) return "auth_revoked";
  return "fetch_failed";
}

// Google's errors hold the request config (bearer token, client secret) and the response body, so
// both mappers read a code from the original and drop it.

/** Maps a failed token refresh. Only `invalid_grant` means that the mailbox owner must reconnect. */
export function toTokenError(error: unknown): ConnectorError {
  const { status, data } = readResponse(error);
  if (isInvalidGrant(data)) return new ConnectorError("auth_revoked");
  return new ConnectorError(status === 429 ? "rate_limited" : "fetch_failed");
}

/** Maps a failed Gmail API call. */
export function toApiError(error: unknown, notFound: NotFoundCode): ConnectorError {
  const { status, data } = readResponse(error);
  // The auth library may refresh the token inside an API call.
  if (status === 401 || isInvalidGrant(data)) return new ConnectorError("auth_revoked");
  if (status === 403) return new ConnectorError(forbiddenCode(data));
  if (status === 404) return new ConnectorError(notFound);
  return new ConnectorError(status === 429 ? "rate_limited" : "fetch_failed");
}
