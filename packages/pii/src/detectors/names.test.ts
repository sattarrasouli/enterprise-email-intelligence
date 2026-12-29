import type { Detection, EntityType } from "@eei/core";
import { describe, expect, it } from "vitest";
import { completeNames } from "./names.js";

/** Runs completeNames with `found` as the only detection and returns what it covers. */
function complete(text: string, found: string, type: EntityType = "PERSON"): string {
  const start = text.indexOf(found);
  const d: Detection = { start, end: start + found.length, type, source: "ner", score: 0.9 };
  const [out] = completeNames(text, [d]);
  return text.slice(out!.start, out!.end);
}

describe("completeNames", () => {
  it.each([
    ["Ask Ada Fernsby today", "Ada", "Ada Fernsby"],
    ["lunch with Ada Fernsby today", "Fernsby", "Ada Fernsby"],
    ["Venerdì Marco Lo Giudice ha scritto", "Giudice", "Marco Lo Giudice"],
    ["Mercoledì Settimio Di Stefano ha scritto", "Di Stefano", "Settimio Di Stefano"],
    ["per Olimpia Dell'Acqua, grazie", "Olimpia", "Olimpia Dell'Acqua"],
    ["with Ludwig van Fernsby today", "Ludwig", "Ludwig van Fernsby"],
  ])("%s: %s becomes %s", (text, found, expected) => {
    expect(complete(text, found)).toBe(expected);
  });

  it.each([
    ["Dear Ada, welcome", "Dear Ada", "Ada"],
    ["Gentile Olimpia Dell'Acqua,", "Gentile Olimpia", "Olimpia Dell'Acqua"],
    ["On Friday Ada wrote", "Ada", "Ada"],
    ["see Ada Monday at ten", "Ada", "Ada"],
  ])("%s: greetings and days are not part of a name", (text, found, expected) => {
    expect(complete(text, found)).toBe(expected);
  });

  it.each([
    ["Ada, Fernsby", "Ada"],
    ["Ada\nFernsby", "Ada"],
    ["Ada IBAN", "Ada"],
    ["pay Ada soon", "Ada"],
    ["Dear", "Dear"],
  ])("%j stays %j", (text, found) => {
    expect(complete(text, found)).toBe(found);
  });

  it("leaves a full name and other types alone", () => {
    expect(complete("With Ada Fernsby Project", "Ada Fernsby")).toBe("Ada Fernsby");
    expect(complete("in Milano Centrale", "Milano", "LOCATION")).toBe("Milano");
  });
});
