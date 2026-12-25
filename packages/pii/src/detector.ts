import type { Detection } from "@eei/core";

export interface Detector {
  name: string;
  detect(text: string, signal: AbortSignal): Promise<Detection[]>;
}
