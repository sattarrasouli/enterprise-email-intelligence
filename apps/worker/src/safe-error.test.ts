import { inspect } from "node:util";
import { ConnectorError } from "@eei/connectors";
import { DbError } from "@eei/db";
import { describe, expect, it } from "vitest";
import { SafeError, toSafeError } from "./safe-error.js";

const SECRET = "Marco Rossi +39 02 1234 5678";
const everything = (e: Error) =>
  [String(e), e.stack, String(e.cause), JSON.stringify(e), inspect(e, { showHidden: true, depth: null })].join("\n");

describe("toSafeError", () => {
  it.each([
    [new ConnectorError("fetch_failed"), "fetch_failed"],
    [new ConnectorError("auth_revoked"), "auth_revoked"],
    [new SafeError("tripwire"), "tripwire"],
    [new DbError({ code: "23505", constraint: "messages_status_check" }), "db_error"],
    [new Error("tripwire"), "internal"],
    [Object.assign(new Error("x"), { code: "tripwire" }), "internal"],
    ["fetch_failed", "internal"],
    [undefined, "internal"],
    [null, "internal"],
  ])("maps %o to %s", (error, code) => {
    const safe = toSafeError(error);
    expect(safe).toBeInstanceOf(SafeError);
    expect(safe).toMatchObject({ code, message: code, stack: `SafeError: ${code}` });
  });

  it("keeps nothing of the original error", () => {
    const cause = new Error(SECRET);
    const errors = [
      new Error(SECRET, { cause }),
      Object.assign(new ConnectorError("fetch_failed"), { message: SECRET, stack: SECRET, cause }),
      Object.assign(new ConnectorError("fetch_failed"), { code: SECRET }),
      Object.assign(new DbError({ code: SECRET }), { cause }),
      new AggregateError([cause], SECRET),
      SECRET,
    ];
    for (const error of errors) expect(everything(toSafeError(error))).not.toMatch(/Marco|1234/);
  });
});
