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
});
