import { describe, expect, it } from "vitest";
import { buildReport, formatTable, reportFileName } from "./report.js";
import type { LangScore, PiiScore } from "./score.js";

const lang = (direct: number, precision: number): LangScore => ({
  direct: { recall: direct, n: 120 },
  quasi: { recall: 0.95, n: 40 },
  special: { recall: 0.975, n: 40 },
  precision,
  failedClosed: 2,
  emails: 200,
  failures: { invalid_input: 0, detector_failed: 1, detector_timeout: 0, tripwire: 1 },
});
const score: PiiScore = { en: lang(0.99, 0.91), it: lang(0.9916, 0.8771) };

describe("formatTable", () => {
  it("prints recall and n per language and class, then precision and failedClosed", () => {
    const lines = formatTable(score).split("\n");
    expect(lines).toContain("en  direct  0.990 (n=120)");
    expect(lines).toContain("en  quasi   0.950 (n=40)");
    expect(lines).toContain("en  special 0.975 (n=40)");
    expect(lines).toContain("it  direct  0.991 (n=120)");
    expect(lines.some((l) => l.includes("precision 0.910"))).toBe(true);
    expect(lines.some((l) => l.startsWith("it") && l.includes("precision 0.877"))).toBe(true);
    expect(lines.some((l) => l.includes("failedClosed 2"))).toBe(true);
    expect(lines).toContain("en  failures  detector_failed 1  detector_timeout 0  invalid_input 0  tripwire 1/200");
  });

  it("truncates rather than rounds, so a value below a target never prints as meeting it", () => {
    const s: PiiScore = { en: lang(0.9895, 0.8499), it: lang(1, 1) };
    const table = formatTable(s);
    expect(table).toContain("en  direct  0.989 (n=120)");
    expect(table).toContain("en  precision 0.849");
    expect(table).toContain("it  direct  1.000 (n=120)");
  });

  it("prints only the requested classes", () => {
    const table = formatTable(score, ["direct"]);
    expect(table).toContain("en  direct  0.990 (n=120)");
    expect(table).not.toContain("quasi");
    expect(table).not.toContain("special");
    expect(table).toContain("precision 0.910");
  });
});

describe("buildReport", () => {
  it("contains scores, config, targets and git SHA only", () => {
    const config = {
      langs: ["en", "it"] as const,
      perLang: 40,
      seed: 1,
      detectors: ["patterns", "ner"] as const,
      classes: ["direct"] as const,
      level: "standard" as const,
      models: { ner: "Xenova/ner", llm: null },
    };
    const r = buildReport({
      score,
      config: { ...config, langs: [...config.langs], detectors: [...config.detectors], classes: [...config.classes] },
      targets: { pass: true, misses: [] },
      gitSha: "abc123",
      createdAt: new Date("2026-12-25T10:11:12.345Z"),
    });
    expect(Object.keys(r).sort()).toEqual(["config", "createdAt", "gitSha", "scores", "targets"]);
    expect(r.scores).toEqual(score);
    expect(r.gitSha).toBe("abc123");
    expect(r.createdAt).toBe("2026-12-25T10:11:12.345Z");
    expect(r.config.models).toEqual({ ner: "Xenova/ner", llm: null });
  });
});

describe("reportFileName", () => {
  it("uses a filesystem-safe ISO timestamp", () => {
    expect(reportFileName(new Date("2026-12-25T10:11:12.345Z"))).toBe("pii-2026-12-25T10-11-12.345Z.json");
  });
});
