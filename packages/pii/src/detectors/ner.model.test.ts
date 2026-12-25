import { describe, expect, it } from "vitest";
import { createNerDetector } from "./ner.js";

describe.skipIf(process.env.RUN_MODEL_TESTS !== "1")("NER model", () => {
  it("finds a person and a location in Italian", async () => {
    const text = "Mi chiamo Giulia Bianchi e vivo a Milano";
    const dets = await createNerDetector({}).detect(text, new AbortController().signal);
    const found = dets.map((d) => [d.type, text.slice(d.start, d.end)]);
    expect(found).toContainEqual(["PERSON", "Giulia Bianchi"]);
    expect(found).toContainEqual(["LOCATION", "Milano"]);
  }, 300_000);

  it("finds a name past the 512-token mark of a dense email", async () => {
    const row = "ref;+39 333 123 4567;IT60X0542811101000000123456;2024-03-01;12,50\n";
    const text = row.repeat(19) + "Contact: Giulia Bianchi\n";
    expect(text.indexOf("Giulia")).toBeGreaterThan(1200);
    const dets = await createNerDetector({}).detect(text, new AbortController().signal);
    const found = dets.map((d) => [d.type, text.slice(d.start, d.end)]);
    expect(found).toContainEqual(["PERSON", "Giulia Bianchi"]);
  }, 300_000);
});
