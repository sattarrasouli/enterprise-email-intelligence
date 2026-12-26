import { createRegistry } from "@eei/llm";
import type { Detector } from "@eei/pii";
import { describe, expect, it, vi } from "vitest";
import { createDetectors, probeDetectors, probeLimits } from "./detectors.js";
import { workerConfig } from "./main.test-util.js";

const config = workerConfig({ databaseUrl: "postgres://unused", redisUrl: "redis://unused" });

describe("detectors", () => {
  it("are patterns, NER and the local model", () => {
    const names = createDetectors(config, createRegistry(config)).map((d) => d.name);
    expect(names).toEqual([expect.any(String), "ner", "contextual"]);
  });

  it("get at least two minutes for the first run, and afterwards exactly the limit for real mail", () => {
    const withLimit = (detectorTimeoutMs: number) => probeLimits({ ...config, pii: { ...config.pii, detectorTimeoutMs } });
    expect(withLimit(20_000)).toEqual({ firstMs: 120_000, typicalMs: 20_000 });
    expect(withLimit(300_000)).toEqual({ firstMs: 300_000, typicalMs: 300_000 });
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
    await expect(probeDetectors([hanging], { firstMs: 20, typicalMs: 5000 })).rejects.toThrow('Detector "hanging" failed its startup check.');
    expect(signal?.aborted).toBe(true);
  });

  it("get a short text first, then one as long as a real message", async () => {
    const detect = vi.fn<Detector["detect"]>(async () => []);
    await probeDetectors([{ name: "d", detect }], { firstMs: 1000, typicalMs: 1000 });
    const [first, typical] = detect.mock.calls.map(([text]) => text.length);
    expect(detect).toHaveBeenCalledTimes(2);
    expect(first).toBeLessThan(100);
    expect(typical).toBeGreaterThan(2700);
    expect(typical).toBeLessThan(3300);
  });

  it("have their own limit for each text", async () => {
    const taking = (firstMs: number, typicalMs: number): Detector => ({
      name: "slow",
      detect: async (text) => {
        await new Promise((resolve) => setTimeout(resolve, text.length > 1000 ? typicalMs : firstMs));
        return [];
      },
    });
    // A slow first run is expected: it loads the model.
    await probeDetectors([taking(150, 0)], { firstMs: 5000, typicalMs: 100 });
    await probeDetectors([taking(0, 50)], { firstMs: 5000, typicalMs: 2000 });
    await expect(probeDetectors([taking(0, 1000)], { firstMs: 5000, typicalMs: 50 })).rejects.toThrow(
      "PII_DETECTOR_TIMEOUT_MS",
    );
  });

  it("are not called slow when they fail on the long text", async () => {
    const broken: Detector = {
      name: "broken",
      detect: async (text) => {
        if (text.length > 1000) throw new Error(text);
        return [];
      },
    };
    await expect(probeDetectors([broken], { firstMs: 1000, typicalMs: 1000 })).rejects.toThrow(
      /^Detector "broken" failed its startup check\.$/,
    );
  });
});
