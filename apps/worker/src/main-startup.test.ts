import { once } from "node:events";
import { type AddressInfo, createServer, type Server } from "node:net";
import { LocalityError } from "@eei/llm";
import type { Detector } from "@eei/pii";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkerConfig } from "./config.js";
import { patterns } from "./ingest.test-util.js";
import { createLogger } from "./log.js";
import { workerConfig } from "./main.test-util.js";
import { startWorker } from "./main.js";

const silent = createLogger({ write: () => {} });

describe("startWorker, before it connects", () => {
  let server: Server;
  let connections: number;
  let config: WorkerConfig;

  beforeEach(async () => {
    connections = 0;
    server = createServer((socket) => {
      connections++;
      socket.destroy();
    });
    await once(server.listen(0, "127.0.0.1"), "listening");
    const { port } = server.address() as AddressInfo;
    config = workerConfig({ databaseUrl: `postgres://u@127.0.0.1:${port}/x`, redisUrl: `redis://127.0.0.1:${port}` });
    return () => void server.close();
  });

  it("refuses to start with a cloud sanitize model", async () => {
    config.llm.sanitize = "deepseek:deepseek-chat";
    config.deepseek = { apiKey: "invented" };
    const detect = vi.fn<Detector["detect"]>(async () => []);
    await expect(startWorker(config, { detectors: [{ name: "d", detect }], logger: silent })).rejects.toThrow(
      LocalityError,
    );
    expect(detect).not.toHaveBeenCalled();
    expect(connections).toBe(0);
  });

  it("refuses to start when a detector fails its probe", async () => {
    let probe = "";
    const broken: Detector = {
      name: "broken",
      detect: async (text) => {
        probe = text;
        throw new Error(`cannot read ${text}`);
      },
    };
    const error = await startWorker(config, { detectors: [patterns, broken], logger: silent }).catch((e: unknown) => e);
    expect(probe).not.toBe("");
    expect(error).toMatchObject({ message: 'Detector "broken" failed its startup check.' });
    expect((error as Error).cause).toBeUndefined();
    expect(connections).toBe(0);
  });

  it("refuses to start when a detector is too slow for real mail", async () => {
    config.pii.detectorTimeoutMs = 100;
    // Stops on abort with an error of its own, as the local model's client does.
    const slow: Detector = {
      name: "slow",
      detect: (text, signal) =>
        new Promise((resolve, reject) => {
          if (text.length < 1000) return resolve([]);
          signal.addEventListener("abort", () => reject(new Error(`aborted: ${text}`)));
        }),
    };
    const error = await startWorker(config, { detectors: [patterns, slow], logger: silent }).catch((e: unknown) => e);
    // The whole message, so it cannot hold any of the text.
    expect(error).toMatchObject({
      message:
        'Detector "slow" is too slow for mail of normal length. ' +
        "Raise PII_DETECTOR_TIMEOUT_MS, or use a smaller or faster model.",
    });
    expect((error as Error).cause).toBeUndefined();
    expect(connections).toBe(0);
  });
});
