import { describe, expect, it } from "vitest";
import { rehydrate } from "./rehydrate.js";
import { ThreadTokens } from "./tokens.js";

describe("rehydrate", () => {
  it("replaces known tokens and leaves unknown and generalized brackets", () => {
    const t = new ThreadTokens();
    t.tokenFor("PERSON", "Marco Rossi");
    expect(rehydrate("Hi [PERSON_1], [AGE: 40-49] [PERSON_9]", t)).toBe("Hi Marco Rossi, [AGE: 40-49] [PERSON_9]");
  });

  it("does not re-expand a value that looks like a token", () => {
    const t = new ThreadTokens();
    t.tokenFor("PERSON", "[EMAIL_1]");
    t.tokenFor("EMAIL", "a@b.com");
    expect(rehydrate("[PERSON_1] [EMAIL_1]", t)).toBe("[EMAIL_1] a@b.com");
  });

  it("handles values containing replacement patterns literally", () => {
    const t = new ThreadTokens();
    t.tokenFor("PERSON", "$& $1");
    expect(rehydrate("[PERSON_1]", t)).toBe("$& $1");
  });
});
