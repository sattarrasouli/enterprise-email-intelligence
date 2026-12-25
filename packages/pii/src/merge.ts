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

/**
 * Drops ORG, then merges each cluster of overlapping spans into one span covering their union, so no
 * part of a losing span is left unredacted. The cluster takes the winner's type, source and score
 * (longest span, then class, then source). Touching spans stay separate. Output is sorted by start.
 */
export function mergeDetections(detections: Detection[]): Detection[] {
  const spans = detections
    .filter((d) => d.type !== "ORG" && d.end > d.start)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const out: Detection[] = [];
  let cluster: Detection[] = [];
  let end = -1;
  const flush = () => {
    if (cluster.length === 0) return;
    const winner = [...cluster].sort(compare)[0]!;
    out.push({ ...winner, start: cluster[0]!.start, end });
  };
  for (const d of spans) {
    if (d.start >= end) {
      flush();
      cluster = [];
    }
    cluster.push(d);
    end = Math.max(end, d.end);
  }
  flush();
  return out;
}
