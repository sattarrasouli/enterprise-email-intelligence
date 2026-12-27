import { describe, expect, it } from "vitest";
import { markSanitized } from "@eei/core/internal";
import { rehydrate, retoken } from "./rehydrate.js";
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

it("leaves the types it is told to leave", () => {
  const t = new ThreadTokens();
  t.tokenFor("PERSON", "Ada");
  t.tokenFor("IBAN", "IT60X");
  expect(rehydrate("[PERSON_1] [IBAN_1]", t, ["IBAN"])).toBe("Ada [IBAN_1]");
});

it("retoken gives each person one token across threads", () => {
  const a = new ThreadTokens();
  a.tokenFor("PERSON", "Ada");
  const b = new ThreadTokens();
  b.tokenFor("PERSON", "Bruno");
  b.tokenFor("PERSON", "ada");
  const all = new ThreadTokens();
  expect(retoken(markSanitized("[PERSON_1] wrote"), a, all)).toBe("[PERSON_1] wrote");
  expect(retoken(markSanitized("[PERSON_1] and [PERSON_2], [PERSON_7]"), b, all)).toBe("[PERSON_2] and [PERSON_1], […]");
});
