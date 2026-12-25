import { classOf, type Detection, type PiiClass } from "@eei/core";

const CLASS_RANK: Record<PiiClass, number> = { special: 0, direct: 1, quasi: 2 };
const SOURCE_RANK: Record<Detection["source"], number> = { pattern: 0, header: 1, ner: 2, llm: 3 };

function compare(a: Detection, b: Detection): number {
  const len = b.end - b.start - (a.end - a.start);
  if (len !== 0) return len;
  const cls = CLASS_RANK[classOf(a.type) ?? "quasi"] - CLASS_RANK[classOf(b.type) ?? "quasi"];
  if (cls !== 0) return cls;
  const src = SOURCE_RANK[a.source] - SOURCE_RANK[b.source];
  return src !== 0 ? src : a.start - b.start;
}

/** Drops ORG and resolves overlaps (longest span, then class, then source). Output is sorted by start. */
export function mergeDetections(detections: Detection[]): Detection[] {
  const ranked = detections.filter((d) => d.type !== "ORG" && d.end > d.start).sort(compare);
  const kept: Detection[] = [];
  for (const d of ranked) {
    if (!kept.some((k) => d.start < k.end && k.start < d.end)) kept.push(d);
  }
  return kept.sort((a, b) => a.start - b.start || a.end - b.end);
}
