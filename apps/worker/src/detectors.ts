import type { AppConfig } from "@eei/core";
import type { ModelRegistry } from "@eei/llm";
import { createContextualDetector, createNerDetector, createPatternDetector, type Detector } from "@eei/pii";
import { UserError } from "./startup.js";

/** Synthetic, and never logged. */
const PROBE = "Please call Mario Rossi in Milano at +39 02 1234 5678.";
/** The first run downloads the NER model, about 135 MB. */
const MIN_PROBE_TIMEOUT_MS = 120_000;

export function createDetectors(config: AppConfig, registry: ModelRegistry): Detector[] {
  return [
    createPatternDetector({ defaultPhoneCountry: config.pii.defaultPhoneCountry }),
    createNerDetector(),
    createContextualDetector(registry.resolveLocal(config.llm.sanitize)),
  ];
}

export const probeTimeoutMs = (config: AppConfig): number =>
  Math.max(MIN_PROBE_TIMEOUT_MS, config.pii.detectorTimeoutMs);

/** Runs every detector once, so a broken model stops the start instead of sending all mail to review. */
export async function probeDetectors(detectors: Detector[], timeoutMs: number): Promise<void> {
  for (const detector of detectors) {
    try {
      await withTimeout((signal) => detector.detect(PROBE, signal), timeoutMs);
    } catch {
      // The original error may quote the text or hold connection details.
      throw new UserError(`Detector "${detector.name}" failed its startup check.`);
    }
  }
}

/** Rejects after `timeoutMs`, even if `work` ignores its signal. */
async function withTimeout(work: (signal: AbortSignal) => Promise<unknown>, timeoutMs: number): Promise<void> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    // Not AbortSignal.timeout: its timer does not keep the process alive.
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("timed out"));
    }, timeoutMs);
  });
  try {
    await Promise.race([work(controller.signal), timedOut]);
  } finally {
    clearTimeout(timer);
  }
}
