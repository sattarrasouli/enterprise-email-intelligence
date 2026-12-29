import { describe, expect, it } from "vitest";
import type { NerToken } from "./align.js";
import { createNerDetector } from "./ner.js";

const sig = () => new AbortController().signal;
const token = (entity: string, word: string): NerToken => ({ entity, word, score: 0.99 });

/** A model that answers from a fixed table and records what it was asked. */
function detectorFor(answers: Record<string, NerToken[]>) {
  const asked: string[] = [];
  const detector = createNerDetector({
    classify: async (text) => {
      asked.push(text);
      return answers[text] ?? [];
    },
  });
  const run = async (text: string) =>
    (await detector.detect(text, sig())).map((d) => `${d.type}:${text.slice(d.start, d.end)}`);
  return { asked, run };
}

describe("names the model takes for organisations", () => {
  it("reports a PERSON when the model sees one in a sentence about a person", async () => {
    const text = "Reference request: Ada Fernsby";
    const { run } = detectorFor({
      [text]: [token("B-ORG", "Ada"), token("I-ORG", "Fernsby")],
      "Ada Fernsby wrote:": [token("B-PER", "Ada"), token("I-PER", "Fernsby")],
    });
    expect(await run(text)).toEqual(["PERSON:Ada Fernsby"]);
  });

  it("keeps an ORG that is still one on the second look", async () => {
    const text = "Invoice from Fernsby Holdings";
    const { run } = detectorFor({
      [text]: [token("B-ORG", "Fernsby"), token("I-ORG", "Holdings")],
      "Fernsby Holdings wrote:": [token("B-ORG", "Fernsby"), token("I-ORG", "Holdings")],
    });
    expect(await run(text)).toEqual(["ORG:Fernsby Holdings"]);
  });

  it("takes an ORG next to a PERSON as the rest of the name, without asking again", async () => {
    const text = "Hello Ada Fernsby, welcome";
    const { asked, run } = detectorFor({ [text]: [token("B-PER", "Ada"), token("B-ORG", "Fernsby")] });
    expect(await run(text)).toEqual(["PERSON:Ada Fernsby", "PERSON:Ada Fernsby"]);
    expect(asked).toEqual([text]);
  });

  it("asks once for a value that occurs twice", async () => {
    const text = "Fernsby and Fernsby";
    const { asked, run } = detectorFor({ [text]: [token("B-ORG", "Fernsby"), token("B-ORG", "Fernsby")] });
    expect(await run(text)).toEqual(["ORG:Fernsby", "ORG:Fernsby"]);
    expect(asked).toEqual([text, "Fernsby wrote:"]);
  });

  it("stops between second looks when aborted", async () => {
    const controller = new AbortController();
    const detector = createNerDetector({
      classify: async () => {
        controller.abort();
        return [token("B-ORG", "Fernsby")];
      },
    });
    await expect(detector.detect("Fernsby", controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  });
});
