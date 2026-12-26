import { type DestinationStream, pino } from "pino";

export interface LogFields {
  orgId?: string;
  mailboxId?: string;
  messageId?: string;
  job?: string;
  outcome?: string;
  code?: string;
  count?: number;
  ms?: number;
}

/** Not pino's own interface: that also takes free text, errors and child bindings. */
export interface Logger {
  info(fields: LogFields): void;
  warn(fields: LogFields): void;
  error(fields: LogFields): void;
}

const ALLOWED: Record<keyof LogFields, "string" | "number"> = {
  orgId: "string",
  mailboxId: "string",
  messageId: "string",
  job: "string",
  outcome: "string",
  code: "string",
  count: "number",
  ms: "number",
};

/** Types do not stop a caller from passing more, so everything not allowed is dropped here. */
function allowedOnly(fields: unknown): LogFields {
  // An error is never a set of fields, even though it may have a `code`.
  if (typeof fields !== "object" || fields === null || fields instanceof Error) return {};
  return Object.fromEntries(
    Object.entries(fields).filter(
      ([key, value]) => Object.hasOwn(ALLOWED, key) && typeof value === ALLOWED[key as keyof LogFields],
    ),
  );
}

/** Writes JSON lines to `destination`, or to stdout. */
export function createLogger(destination?: DestinationStream): Logger {
  // `base: null` leaves out the host name and process ID.
  const options = { base: null };
  const log = destination ? pino(options, destination) : pino(options);
  return {
    info: (fields) => log.info(allowedOnly(fields)),
    warn: (fields) => log.warn(allowedOnly(fields)),
    error: (fields) => log.error(allowedOnly(fields)),
  };
}
