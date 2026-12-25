import { describe, expect, it } from "vitest";
import { decideGate } from "./gate.js";
import type { LangScore, PiiScore } from "./score.js";

const lang = (over: Partial<LangScore["failures"]> = {}, emails = 200): LangScore => {
  const failures = { invalid_input: 0, detector_failed: 0, detector_timeout: 0, tripwire: 0, ...over };
  return {
    direct: { recall: 1, n: 100 }, quasi: { recall: 1, n: 0 }, special: { recall: 1, n: 0 },
    precision: 1, emails, failures,
    failedClosed: Object.values(failures).reduce((a, b) => a + b, 0),
  };
};
const score = (en: LangScore, it: LangScore): PiiScore => ({ en, it });

describe("decideGate", () => {
  it("passes when targets are met and nothing failed", () => {
    expect(decideGate(score(lang(), lang()), ["direct"])).toEqual({ pass: true, misses: [] });
  });

  it("fails on any detector error, timeout or invalid input, even with perfect recall", () => {
    for (const reason of ["detector_failed", "detector_timeout", "invalid_input"] as const) {
      const r = decideGate(score(lang(), lang({ [reason]: 1 })), ["direct"]);
      expect(r.pass).toBe(false);
      expect(r.misses.join(";")).toContain("it.");
      expect(r.misses.join(";")).toContain(`${reason} 1`);
    }
  });

  it("allows tripwires up to 1% of a language's emails and fails above", () => {
    expect(decideGate(score(lang({ tripwire: 2 }), lang()), ["direct"]).pass).toBe(true);
    const r = decideGate(score(lang({ tripwire: 3 }), lang()), ["direct"]);
    expect(r.pass).toBe(false);
    expect(r.misses).toEqual(["en.tripwire 3/200 > 1%"]);
  });

  it("keeps the recall and precision misses from meetsTargets", () => {
    const en = { ...lang(), direct: { recall: 0.98, n: 100 } };
    const r = decideGate(score(en, lang()), ["direct"]);
    expect(r.misses).toEqual(["en.direct 0.980 < 0.99"]);
  });

  it("treats a language with no emails as having no tripwires", () => {
    expect(decideGate(score(lang({}, 0), lang()), ["direct"]).pass).toBe(true);
  });
});
