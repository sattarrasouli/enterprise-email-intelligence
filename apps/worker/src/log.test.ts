import { describe, expect, it } from "vitest";
import { createLogger, type LogFields } from "./log.js";

function capture() {
  const lines: string[] = [];
  return { lines, logger: createLogger({ write: (line) => void lines.push(line) }) };
}

describe("createLogger", () => {
  it("writes the allowed fields", () => {
    const { lines, logger } = capture();
    const fields: Required<LogFields> = {
      orgId: "o",
      mailboxId: "b",
      messageId: "a1",
      job: "ingest",
      outcome: "stored",
      code: "internal",
      count: 2,
      ms: 5,
    };
    logger.info(fields);
    logger.warn({ outcome: "retry" });
    logger.error({ outcome: "failed" });
    expect(lines.map((line) => JSON.parse(line))).toEqual([
      { level: 30, time: expect.any(Number), ...fields },
      { level: 40, time: expect.any(Number), outcome: "retry" },
      { level: 50, time: expect.any(Number), outcome: "failed" },
    ]);
  });

  it("drops everything else a caller passes", () => {
    const { lines, logger } = capture();
    const secret = "Marco Rossi";
    const unsafe = [
      { email: secret, err: new Error(secret), msg: secret, job: "ingest" },
      { code: { nested: secret }, outcome: [secret], ms: new Error(secret) },
      new Error(secret),
      Object.assign(new Error(secret), { code: secret }),
      secret,
      null,
      undefined,
    ];
    for (const fields of unsafe) {
      const loose = logger.error as (...args: unknown[]) => void;
      loose(fields, secret, new Error(secret));
    }
    expect(lines).toHaveLength(unsafe.length);
    expect(lines.join("")).not.toContain("Marco");
    expect(JSON.parse(lines[0]!)).toEqual({ level: 50, time: expect.any(Number), job: "ingest" });
  });
});
