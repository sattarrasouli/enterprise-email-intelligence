import { describe, expect, it } from "vitest";
import { acceptRewrite, formatVariants, sameSlotMultiset } from "./paraphrase.js";
import { tpl } from "./schema.js";

const orig = tpl("Hi {{PERSON}}", "Call {{PHONE}} or {{PHONE}}.", "{{FROM_NAME}}");

describe("paraphrase validation", () => {
  it("compares slot multisets ignoring order", () => {
    expect(sameSlotMultiset(orig, tpl("Re {{PERSON}}", "{{FROM_NAME}}: {{PHONE}}, {{PHONE}}"))).toBe(true);
    expect(sameSlotMultiset(orig, tpl("Re {{PERSON}}", "{{FROM_NAME}}: {{PHONE}}"))).toBe(false);
    expect(sameSlotMultiset(orig, tpl("Re {{PERSON}}", "{{FROM_NAME}} {{PHONE}} {{PHONE}} {{EMAIL}}"))).toBe(false);
  });
  it("rejects copies, stray braces and slot changes", () => {
    expect(acceptRewrite(orig, orig)).toBe(false);
    expect(acceptRewrite(orig, tpl("Hello {{PERSON}}", "Ring {{PHONE}} or {{PHONE}}.", "{{FROM_NAME}}"))).toBe(true);
    expect(acceptRewrite(orig, tpl("Hello {{PERSON}}", "Ring {{PHONE} or {{PHONE}}.", "{{FROM_NAME}}"))).toBe(false);
    expect(acceptRewrite(orig, tpl("Hello {{PERSON}}", "Ring {{PHONE}}.", "{{FROM_NAME}}"))).toBe(false);
  });
  it("formats variants as TS source", () => {
    const out = formatVariants("x", [tpl("S", "a", "", "b")]);
    expect(out).toBe('export const x: EmailTemplate[] = [\n  tpl("S",\n    "a", "", "b"),\n];');
  });
});
