export type ConnectorErrorCode =
  | "parse_failed"
  | "fetch_failed"
  | "rate_limited"
  | "not_found"
  | "history_expired"
  | "auth_revoked";

/** Carries only a code: the original error may quote mail content, so no `cause` is kept. */
export class ConnectorError extends Error {
  readonly code: ConnectorErrorCode;

  constructor(code: ConnectorErrorCode) {
    super(code);
    this.name = "ConnectorError";
    this.code = code;
  }
}
