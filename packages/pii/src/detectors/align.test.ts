import { describe, expect, it } from "vitest";
import { alignTokens, type NerToken } from "./align.js";

const t = (entity: string, word: string, score = 0.99): NerToken => ({ entity, word, score });

describe("alignTokens", () => {
  it("merges B/I tokens into one PERSON", () => {
    const text = "Hi Marco Rossi!";
    const d = alignTokens(text, [t("B-PER", "Marco"), t("I-PER", "Rossi")]);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ type: "PERSON", source: "ner" });
    expect(text.slice(d[0]!.start, d[0]!.end)).toBe("Marco Rossi");
  });

  it("reassembles subwords and apostrophes into a single detection", () => {
    const text = "Ciao Niccolò D'Angelo, grazie";
    const d = alignTokens(text, [
      t("B-PER", "Nic"), t("I-PER", "##col"), t("I-PER", "##ò"),
      t("I-PER", "D"), t("I-PER", "'"), t("I-PER", "Angelo"),
    ]);
    expect(d).toHaveLength(1);
    expect(text.slice(d[0]!.start, d[0]!.end)).toBe("Niccolò D'Angelo");
  });

  it("skips tokens that are not found and still aligns the next", () => {
    const text = "Hello Anna";
    const d = alignTokens(text, [t("B-PER", "Zzzz"), t("B-PER", "Anna")]);
    expect(d).toHaveLength(1);
    expect(text.slice(d[0]!.start, d[0]!.end)).toBe("Anna");
  });

  it("drops low-score entities and uses the average score", () => {
    expect(alignTokens("Anna Bianchi", [t("B-PER", "Anna", 0.3)])).toEqual([]);
    const d = alignTokens("Anna Bianchi", [t("B-PER", "Anna", 0.9), t("I-PER", "Bianchi", 0.6)]);
    expect(d[0]!.score).toBeCloseTo(0.75);
  });

  it("maps types and drops MISC", () => {
    const text = "Roma Fiat Foo";
    const d = alignTokens(text, [t("B-LOC", "Roma"), t("B-ORG", "Fiat"), t("B-MISC", "Foo")]);
    expect(d.map((x) => x.type)).toEqual(["LOCATION", "ORG"]);
  });

  it("splits adjacent entities on B- and on a disallowed gap", () => {
    const text = "Anna, Marco";
    expect(alignTokens(text, [t("B-PER", "Anna"), t("I-PER", "Marco")])).toHaveLength(2);
    expect(alignTokens("Anna Marco", [t("B-PER", "Anna"), t("B-PER", "Marco")])).toHaveLength(2);
  });

  it("splits when type changes", () => {
    expect(alignTokens("Anna Roma", [t("B-PER", "Anna"), t("I-LOC", "Roma")])).toHaveLength(2);
  });

  it("falls back to case-insensitive search with valid offsets", () => {
    const text = "MARCO ROSSI";
    const d = alignTokens(text, [t("B-PER", "marco"), t("I-PER", "rossi")]);
    expect(text.slice(d[0]!.start, d[0]!.end)).toBe("MARCO ROSSI");
  });

  it("keeps offsets valid when lower-casing changes length", () => {
    const text = "İstanbul Anna";
    const d = alignTokens(text, [t("B-PER", "Anna")]);
    expect(text.slice(d[0]!.start, d[0]!.end)).toBe("Anna");
    const d2 = alignTokens("İİ ANNA", [t("B-PER", "anna")]);
    expect("İİ ANNA".slice(d2[0]!.start, d2[0]!.end)).toBe("ANNA");
  });

  it("strips the sentencepiece marker", () => {
    const text = "Hi Marco";
    const d = alignTokens(text, [t("B-PER", "▁Marco")]);
    expect(text.slice(d[0]!.start, d[0]!.end)).toBe("Marco");
  });

  it("recovers from accent-stripped subwords without leaking fragments", () => {
    const text = "Ciao Niccolò D'Angelo!";
    const d = alignTokens(text, [
      t("B-PER", "Nic"), t("I-PER", "##col"), t("I-PER", "##o"),
      t("I-PER", "D"), t("I-PER", "'"), t("I-PER", "Angelo"),
    ]);
    expect(d).toHaveLength(1);
    expect(text.slice(d[0]!.start, d[0]!.end)).toBe("Niccolò D'Angelo");
  });

  it("does not leave a fragment around an unknown piece", () => {
    const text = "Mario Ü Rossi";
    const d = alignTokens(text, [t("B-PER", "Mario"), t("I-PER", "[UNK]"), t("I-PER", "Rossi")]);
    const covered = d.map((x) => text.slice(x.start, x.end)).join("|");
    expect(covered).toContain("Mario");
    expect(covered).toContain("Rossi");
  });

  it("keeps an apostrophe token inside one name", () => {
    const text = "Ludovica Dell'Acqua";
    const d = alignTokens(text, [
      t("B-PER", "Ludovica"), t("I-PER", "Dell"), t("I-PER", "'"), t("I-PER", "Acqua"),
    ]);
    expect(d).toHaveLength(1);
    expect(text.slice(d[0]!.start, d[0]!.end)).toBe("Ludovica Dell'Acqua");
  });

  it("aligns a B- token far after the cursor", () => {
    const text = "Anna " + "filler words here and more ".repeat(5) + "Giovanni";
    const d = alignTokens(text, [t("B-PER", "Anna"), t("B-PER", "Giovanni")]);
    expect(d.map((x) => text.slice(x.start, x.end))).toEqual(["Anna", "Giovanni"]);
  });

  it("snaps entities to word boundaries", () => {
    const text = "Dear Niccolò,";
    const d = alignTokens(text, [t("B-PER", "Nic"), t("I-PER", "##col")]);
    expect(text.slice(d[0]!.start, d[0]!.end)).toBe("Niccolò");
  });

  it("keeps its place through tokens outside any entity", () => {
    const text = "In Italia: Ippolita";
    const tokens = [t("O", "In"), t("O", "Italia"), t("O", ":"), t("B-PER", "I"), t("I-PER", "##ppo"), t("I-PER", "##lita")];
    expect(alignTokens(text, tokens)).toMatchObject([{ start: 11, end: 19, type: "PERSON" }]);
  });

  it("steps over words the model could not read, using the token index", () => {
    const text = "\u{1F600} Ivanishvili at Ivo";
    const tokens = [
      { ...t("O", "at"), index: 3 },
      { ...t("B-PER", "I"), index: 4 },
      { ...t("I-PER", "##vo"), index: 5 },
    ];
    expect(alignTokens(text, tokens)).toMatchObject([{ start: 18, end: 21, type: "PERSON" }]);
  });

  it("keeps a name when only one of its pieces is uncertain", () => {
    const tokens = [
      { entity: "B-PER", word: "Per", score: 0.98 },
      { entity: "I-PER", word: "##dita", score: 0.43 },
      { entity: "I-PER", word: "Rossi", score: 0.99 },
    ];
    expect(alignTokens("Perdita Rossi", tokens)).toMatchObject([{ start: 0, end: 13 }]);
  });
});
