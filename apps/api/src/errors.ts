import { ConnectorError, OAuthError } from "@eei/connectors";
import { DbError } from "@eei/db";
import { z } from "zod";

/** An answer the client can act on. The code is all it gets. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(code);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export const notFound = () => new ApiError(404, "not_found");
export const forbidden = () => new ApiError(403, "forbidden");

/** Never quotes the error: it can hold mail content, tokens or stored values. */
export function toResponse(error: unknown): { status: number; code: string; logCode: string } {
  if (error instanceof ApiError) return { status: error.status, code: error.code, logCode: error.code };
  if (error instanceof z.ZodError) return { status: 400, code: "invalid_input", logCode: "invalid_input" };
  if (error instanceof ConnectorError || error instanceof OAuthError) {
    return { status: 502, code: "google_failed", logCode: error.code };
  }
  if (error instanceof DbError) return { status: 500, code: "internal", logCode: `db_${error.code}` };
  // Fastify's own refusals, such as a body that is not JSON.
  const status = (error as { statusCode?: unknown } | null)?.statusCode;
  if (typeof status === "number" && status >= 400 && status < 500) return { status, code: "bad_request", logCode: "bad_request" };
  return { status: 500, code: "internal", logCode: "internal" };
}

export function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  return schema.parse(input);
}
