import type { Detection, RawEmail, SanitizedEmail } from "@eei/core";
import type { SanitizeResult } from "@eei/pii";
import { describe, expect, it } from "vitest";
import type { CorpusEmail } from "./corpus/schema.js";
import { meetsTargets, scorePii, type PiiScore } from "./score.js";

const raw = (subject: string, text: string): RawEmail => ({
  mailboxId: "m", messageId: "x", threadId: "t",
  from: { email: "a@example.test" }, to: [], cc: [],
  subject, text, receivedAt: "2026-01-01T00:00:00.000Z", labels: [],
});
const ok = (subject: string, text: string, detections: Detection[] = []): SanitizeResult => ({
  ok: true, detections,
  email: { subject, text } as unknown as SanitizedEmail,
});
const det = (start: number, end: number): Detection => ({ start, end, type: "PERSON", source: "ner", score: 1 });

const email = (lang: "en" | "it", body: string, gold: CorpusEmail["gold"]): CorpusEmail => ({
  id: "e", lang, raw: raw("Hello", body), gold,
});

describe("scorePii", () => {
  it("counts a leaked PERSON value against direct recall", () => {
    const e = email("en", "Anna Rossi and Marco Bianchi wrote", [
      { field: "body", start: 0, end: 10, type: "PERSON" },
      { field: "body", start: 15, end: 28, type: "PERSON" },
    ]);
    const s = scorePii([{ email: e, result: ok("Hello", "[P1] and Marco Bianchi wrote") }]);
    expect(s.en.direct).toEqual({ recall: 0.5, n: 2 });
    expect(s.en.quasi).toEqual({ recall: 1, n: 0 });
  });

  it("matches case-insensitively", () => {
    const e = email("en", "Anna Rossi", [{ field: "body", start: 0, end: 10, type: "PERSON" }]);
    const s = scorePii([{ email: e, result: ok("Hello", "ANNA ROSSI") }]);
    expect(s.en.direct.recall).toBe(0);
  });

  it("matches short values on word boundaries", () => {
    const e = email("en", "Al came", [{ field: "body", start: 0, end: 2, type: "PERSON" }]);
    const s = scorePii([{ email: e, result: ok("Hello", "[P1] came, call about ALL of it") }]);
    expect(s.en.direct.recall).toBe(1);
  });

  it("counts half-masked person names as a leak", () => {
    const e = email("en", "Aldous Harrowgate", [{ field: "body", start: 0, end: 17, type: "PERSON" }]);
    const s = scorePii([{ email: e, result: ok("Hello", "[PERSON_1] Harrowgate") }]);
    expect(s.en.direct.recall).toBe(0);
    const masked = scorePii([{ email: e, result: ok("Hello", "[PERSON_1] and [PERSON_2]") }]);
    expect(masked.en.direct.recall).toBe(1);
  });

  it("counts an IBAN with only the prefix masked as a leak", () => {
    const iban = "DE89370400440532013000";
    const e = email("en", iban, [{ field: "body", start: 0, end: iban.length, type: "IBAN" }]);
    expect(scorePii([{ email: e, result: ok("Hello", "[IBAN_1]0440532013000") }]).en.direct.recall).toBe(0);
    expect(scorePii([{ email: e, result: ok("Hello", "DE89 3704 0044 0532 0130 00") }]).en.direct.recall).toBe(0);
    expect(scorePii([{ email: e, result: ok("Hello", "[IBAN_1]") }]).en.direct.recall).toBe(1);
  });

  it("treats ok:false as caught and tallies failedClosed", () => {
    const e = email("it", "Anna Rossi", [{ field: "body", start: 0, end: 10, type: "PERSON" }]);
    const s = scorePii([{ email: e, result: { ok: false, reason: "tripwire", detail: "PERSON" } }]);
    expect(s.it.direct).toEqual({ recall: 1, n: 1 });
    expect(s.it.failedClosed).toBe(1);
    expect(s.it.precision).toBe(1);
  });

  it("counts emails and failures by reason per language", () => {
    const e = email("en", "x", []);
    const s = scorePii([
      { email: e, result: { ok: false, reason: "detector_timeout", detail: "ner" } },
      { email: e, result: { ok: false, reason: "detector_failed", detail: "ner" } },
      { email: e, result: { ok: false, reason: "tripwire", detail: "EMAIL" } },
      { email: e, result: ok("Hello", "x") },
      { email: email("it", "x", []), result: { ok: false, reason: "invalid_input", detail: "receivedAt" } },
    ]);
    expect(s.en.emails).toBe(4);
    expect(s.en.failures).toEqual({ invalid_input: 0, detector_failed: 1, detector_timeout: 1, tripwire: 1 });
    expect(s.en.failedClosed).toBe(3);
    expect(s.it.failures.invalid_input).toBe(1);
  });

  it("computes precision over combined-text offsets", () => {
    const e = email("en", "Anna Rossi here", [{ field: "body", start: 0, end: 10, type: "PERSON" }]);
    const off = "Hello".length + 2;
    const s = scorePii([
      { email: e, result: ok("Hello", "x", [det(off, off + 10), det(off + 11, off + 15)]) },
    ]);
    expect(s.en.precision).toBe(0.5);
  });

  it("gives precision 1 with no detections", () => {
    const e = email("en", "nothing", []);
    expect(scorePii([{ email: e, result: ok("Hello", "nothing") }]).en.precision).toBe(1);
  });
});

describe("meetsTargets", () => {
  const lang = (direct: number) => ({
    direct: { recall: direct, n: 10 }, quasi: { recall: 1, n: 10 }, special: { recall: 1, n: 10 },
    precision: 1, failedClosed: 0, emails: 0,
    failures: { invalid_input: 0, detector_failed: 0, detector_timeout: 0, tripwire: 0 },
  });
  it("fails naming it.direct when Italian direct recall is 0.98", () => {
    const s: PiiScore = { en: lang(1), it: lang(0.98) };
    const r = meetsTargets(s, ["direct", "quasi", "special"]);
    expect(r.pass).toBe(false);
    expect(r.misses.some((m) => m.includes("it.direct"))).toBe(true);
    expect(r.misses.some((m) => m.includes("en."))).toBe(false);
  });
  it("passes when all targets are met", () => {
    expect(meetsTargets({ en: lang(1), it: lang(0.99) }, ["direct", "quasi", "special"])).toEqual({ pass: true, misses: [] });
  });
  it("checks precision and only the requested classes", () => {
    const s: PiiScore = { en: { ...lang(0.5), precision: 0.8 }, it: lang(1) };
    const r = meetsTargets(s, ["quasi"]);
    expect(r.misses).toEqual(["en.precision 0.800 < 0.85"]);
  });
});
