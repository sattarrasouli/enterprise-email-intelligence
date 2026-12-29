import { describe, expect, it } from "vitest";
import { markSanitized } from "./internal.js";
import { joinSanitized, sanitized, truncateSanitized } from "./sanitized.js";

describe("sanitized text helpers", () => {
  it("fills a template and joins parts", () => {
    const a = sanitized`From: ${markSanitized("[PERSON_1]")} (${2})`;
    expect(a).toBe("From: [PERSON_1] (2)");
    expect(joinSanitized([a, a], "\n")).toBe(`${a}\n${a}`);
    expect(sanitized`fixed`).toBe("fixed");
  });

  it("never cuts a token in half", () => {
    expect(truncateSanitized(markSanitized("Ask [PERSON_12] today"), 11)).toBe("Ask …");
    expect(truncateSanitized(markSanitized("Ask [PERSON_12] today"), 100)).toBe("Ask [PERSON_12] today");
  });
});
