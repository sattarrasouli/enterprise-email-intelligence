import { describe, expect, it } from "vitest";
import { ThreadTokens } from "./tokens.js";

describe("ThreadTokens", () => {
  it("is consistent across case, whitespace and unicode form", () => {
    const t = new ThreadTokens();
    expect(t.tokenFor("PERSON", "Marco Rossi")).toBe("[PERSON_1]");
    expect(t.tokenFor("PERSON", "MARCO  rossi")).toBe("[PERSON_1]");
    expect(t.tokenFor("PERSON", "marco rossi")).toBe("[PERSON_1]");
    expect(t.tokenFor("PERSON", "Marco Rossi ")).toBe("[PERSON_1]");
    expect(t.tokenFor("PERSON", "Marco")).toBe("[PERSON_2]");
    expect(t.tokenFor("EMAIL", "a@b.it")).toBe("[EMAIL_1]");
  });
  it("normalizes NFC", () => {
    const t = new ThreadTokens();
    expect(t.tokenFor("PERSON", "José")).toBe(t.tokenFor("PERSON", "José"));
  });
  it("keeps first-seen original value in entries", () => {
    const t = new ThreadTokens();
    t.tokenFor("PERSON", "Marco Rossi");
    t.tokenFor("PERSON", "MARCO ROSSI");
    expect(t.entries()).toEqual([{ token: "[PERSON_1]", type: "PERSON", value: "Marco Rossi" }]);
  });
  it("round-trips through JSON keeping counters", () => {
    const t = new ThreadTokens();
    t.tokenFor("PERSON", "Marco Rossi");
    t.tokenFor("EMAIL", "a@b.it");
    const r = ThreadTokens.fromJSON(JSON.parse(JSON.stringify(t.toJSON())));
    expect(r.entries()).toEqual(t.entries());
    expect(r.tokenFor("PERSON", "marco rossi")).toBe("[PERSON_1]");
    expect(r.tokenFor("PERSON", "Anna")).toBe("[PERSON_2]");
    expect(r.tokenFor("EMAIL", "c@d.it")).toBe("[EMAIL_2]");
  });
  it("rejects malformed JSON", () => {
    expect(() => ThreadTokens.fromJSON(null)).toThrow();
    expect(() => ThreadTokens.fromJSON({ entries: [{ token: "x", type: "NOPE", value: "v" }] })).toThrow();
    expect(() => ThreadTokens.fromJSON({ entries: [{ token: "[PERSON_1]", type: "PERSON" }] })).toThrow();
    expect(() => ThreadTokens.fromJSON({})).toThrow();
  });
  it("rejects entries whose token does not match type or number", () => {
    expect(() => ThreadTokens.fromJSON({ entries: [{ token: "[EMAIL_1]", type: "PERSON", value: "x" }] })).toThrow();
    expect(() => ThreadTokens.fromJSON({ entries: [
      { token: "[PERSON_1]", type: "PERSON", value: "a" }, { token: "[PERSON_1]", type: "PERSON", value: "b" },
    ] })).toThrow();
  });
  it("does not leak values in error messages", () => {
    try { ThreadTokens.fromJSON({ entries: [{ token: "[PERSON_1]", type: "NOPE", value: "SECRET-VALUE" }] }); }
    catch (e) { expect(String(e)).not.toContain("SECRET-VALUE"); }
  });
});
