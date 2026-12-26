import { describe, expect, it } from "vitest";
import { cleanText, MAX_TEXT_CHARS } from "./text.js";

describe("cleanText", () => {
  it("leaves short text alone", () => {
    expect(cleanText("Ciao Giulia,\n  a domani? #3")).toBe("Ciao Giulia,\n  a domani? #3");
  });

  it("strips query strings and fragments from URLs", () => {
    expect(cleanText("see https://x.example/u?e=marco%40x.it#a now")).toBe("see https://x.example/u now");
    expect(cleanText("HTTP://x.example/u#frag and www.x.example/p?q=1")).toBe("HTTP://x.example/u and www.x.example/p");
    expect(cleanText("write to mailto:anna@x.example?subject=ciao")).toBe("write to mailto:anna@x.example");
  });

  it.each([
    ["(https://x.example/a?b=c)", "(https://x.example/a)"],
    ["[https://x.example/a?b=c].", "[https://x.example/a]."],
    ["<https://x.example/a#f>", "<https://x.example/a>"],
    ['"https://x.example/a?b=c", ok', '"https://x.example/a", ok'],
    ["read https://x.example/a?b=c. Then", "read https://x.example/a. Then"],
    ["have you seen https://x.example/a?", "have you seen https://x.example/a?"],
    ["https://x.example/w_(y)?q=(1)", "https://x.example/w_(y)"],
    ["(see https://x.example/a?q=(1))", "(see https://x.example/a)"],
  ])("keeps the punctuation around a URL: %s", (input, expected) => {
    expect(cleanText(input)).toBe(expected);
  });

  it.each([
    ["[https://x.example/a?b=c]Marco", "[https://x.example/a]Marco"],
    ["(https://x.example/a#f)Marco Rossi", "(https://x.example/a)Marco Rossi"],
    ["{https://x.example/a?b=c}Marco", "{https://x.example/a}Marco"],
    ["'https://x.example/a?b=c'Marco", "'https://x.example/a'Marco"],
    ["‘https://x.example/a?b=c’Marco", "‘https://x.example/a’Marco"],
    ["«https://x.example/a?b=c»Marco", "«https://x.example/a»Marco"],
    ["“https://x.example/a?b=c”Marco", "“https://x.example/a”Marco"],
    ["[https://t.example/x]Marco#3", "[https://t.example/x]Marco#3"],
    ["[https://x.example/a?q=1][https://x.example/b?q=2]ok", "[https://x.example/a][https://x.example/b]ok"],
    ["https://x.example/a?n=D'Angelo ok", "https://x.example/a ok"],
    ["https://x.example/a?i[0]=Marco ok", "https://x.example/a ok"],
  ])("keeps the text after a delimited URL: %s", (input, expected) => {
    expect(cleanText(input)).toBe(expected);
  });

  it("removes NUL characters", () => {
    expect(cleanText("Ma\u0000rco")).toBe("Marco");
  });

  it("removes invisible characters that split words, but not joiners that shape them", () => {
    expect(cleanText("ma\u200brco\u2060@x\u00ad.exa\ufeffmple gi\u200c\u200dulia")).toBe("marco@x.example giulia");
    expect(cleanText("👩\u200d💻 می\u200cخواهم")).toBe("👩\u200d💻 می\u200cخواهم");
  });

  it("keeps text of exactly the limit", () => {
    const text = "a ".repeat(MAX_TEXT_CHARS / 2);
    expect(cleanText(text)).toBe(text);
  });

  it("cuts long text at whitespace, never inside a word", () => {
    const out = cleanText("a".repeat(49_990) + " marco.rossi@example.com tail");
    expect(out).toBe("a".repeat(49_990));
  });

  it("cuts at a newline rather than inside a spaced phone number", () => {
    const out = cleanText("a".repeat(49_985) + "\nTel +39 333 123 4567");
    expect(out).toBe("a".repeat(49_985));
  });

  it("ignores a newline more than 2,000 characters before the limit", () => {
    const out = cleanText("a".repeat(100) + "\n" + "b".repeat(49_000) + " " + "c".repeat(2_000));
    expect(out).toBe("a".repeat(100) + "\n" + "b".repeat(49_000));
  });

  it("returns nothing when there is no whitespace to cut at", () => {
    expect(cleanText("a".repeat(MAX_TEXT_CHARS + 1))).toBe("");
  });

  it("introduces no lone surrogate when cutting", () => {
    const out = cleanText("x " + "😀".repeat(30_000));
    expect(out).toBe("x");
    expect(out).not.toMatch(/\p{Surrogate}/u);
  });
});
