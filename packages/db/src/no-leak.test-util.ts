import { inspect } from "node:util";
import { expect } from "vitest";

/** Checks every way an error is usually turned into text, including hidden properties and the cause. */
export function expectNoLeak(error: unknown, secrets: string[]): void {
  const { stack, cause } = error as Error;
  const text = [
    String(error),
    stack,
    String(cause),
    inspect(error, { showHidden: true, depth: null, maxStringLength: null, maxArrayLength: null }),
    JSON.stringify(error),
  ].join("\n");
  for (const secret of secrets) expect(text).not.toContain(secret);
}
