import { createRegistry } from "@eei/llm";
import type { Detector } from "@eei/pii";
import { describe, expect, it } from "vitest";
import { createDetectors, probeDetectors, probeTimeoutMs } from "./detectors.js";
import { workerConfig } from "./main.test-util.js";

const config = workerConfig({ databaseUrl: "postgres://unused", redisUrl: "redis://unused" });

describe("detectors", () => {
  it("are patterns, NER and the local model", () => {
    const names = createDetectors(config, createRegistry(config)).map((d) => d.name);
    expect(names).toEqual([expect.any(String), "ner", "contextual"]);
  });

  it("get at least two minutes for their probe, or their own limit if longer", () => {
    const withLimit = (detectorTimeoutMs: number) =>
      probeTimeoutMs({ ...config, pii: { ...config.pii, detectorTimeoutMs } });
    expect(withLimit(20_000)).toBe(120_000);
    expect(withLimit(300_000)).toBe(300_000);
  });

  it("fail the probe when they never answer", async () => {
    let signal: AbortSignal | undefined;
    const hanging: Detector = {
      name: "hanging",
      detect: (_text, s) => {
        signal = s;
        return new Promise(() => {});
      },
    };
    await expect(probeDetectors([hanging], 20)).rejects.toThrow('Detector "hanging" failed its startup check.');
    expect(signal?.aborted).toBe(true);
  });
});
