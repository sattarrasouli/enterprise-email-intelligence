import {
  classOf,
  ENTITY_TYPES,
  type Address,
  type Detection,
  RawEmailSchema,
  type RawEmail,
  type SanitizedAddress,
  type SanitizedEmail,
} from "@eei/core";
import { markSanitized } from "@eei/core/internal";
import { z } from "zod";
import type { Detector } from "./detector.js";
import { contextualChunks } from "./detectors/chunk.js";
import { detectDirectPatterns } from "./detectors/patterns.js";
import { generalize, type GeneralizeLevel } from "./generalize.js";
import { headerDetections } from "./headers.js";
import { mergeDetections } from "./merge.js";
import { ThreadTokens } from "./tokens.js";

const SEPARATOR = "\n\n";
/** setTimeout turns anything longer into 1 ms. */
const MAX_TIMER_MS = 2 ** 31 - 1;

const OptionsSchema = z.object({
  level: z.enum(["standard", "strict"]),
  /** How long each detector may take per 6,000-character chunk of the text. */
  detectorTimeoutMs: z.number().int().positive(),
  defaultPhoneCountry: z.string(),
  orgDomains: z.array(z.string()),
  allowlist: z.array(z.string()),
});
export type SanitizerOptions = z.infer<typeof OptionsSchema>;

export type SanitizeResult =
  | { ok: true; email: SanitizedEmail; detections: Detection[] }
  /** `detail` is the detector name, the matched entity type or an input field path, never a value. */
  | { ok: false; reason: "invalid_input" | "detector_failed" | "detector_timeout" | "tripwire"; detail: string };

export type Sanitizer = { sanitize(email: RawEmail, tokens: ThreadTokens): Promise<SanitizeResult> };

type Outcome = { kind: "ok"; detections: Detection[] } | { kind: "failed" } | { kind: "timeout" };

const ENTITY_TYPE_SET = new Set<string>(ENTITY_TYPES);

function validDetections(value: unknown, length: number): value is Detection[] {
  return (
    Array.isArray(value) &&
    value.every(
      (d: Partial<Detection>) =>
        Number.isInteger(d.start) &&
        Number.isInteger(d.end) &&
        0 <= (d.start as number) &&
        (d.start as number) <= (d.end as number) &&
        (d.end as number) <= length &&
        typeof d.type === "string" &&
        ENTITY_TYPE_SET.has(d.type),
    )
  );
}

/** Races one detector against its timeout. A late result is discarded; errors are never inspected. */
async function runDetector(detector: Detector, text: string, timeoutMs: number): Promise<Outcome> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<Outcome>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve({ kind: "timeout" });
    }, timeoutMs);
  });
  const run = (async () => detector.detect(text, controller.signal))().then(
    (detections): Outcome => (validDetections(detections, text.length) ? { kind: "ok", detections } : { kind: "failed" }),
    (): Outcome => ({ kind: "failed" }),
  );
  try {
    return await Promise.race([run, timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

const fold = (s: string): string => s.trim().toLowerCase();

type Rewritten = { text: string; tripwireView: string };

/**
 * Rewrites `combined[from, to)`, replacing each detection (clipped to the range) with a token or a
 * generalized form. Replacements are computed in document order so token numbering reads naturally.
 * `tripwireView` is the same output with every inserted replacement blanked, so the tripwire sees all
 * original text that was kept, including any bracketed text the email itself contained.
 */
function rewrite(
  combined: string,
  from: number,
  to: number,
  detections: Detection[],
  tokens: ThreadTokens,
  level: GeneralizeLevel,
): Rewritten {
  let text = "";
  let tripwireView = "";
  let cursor = from;
  for (const d of detections) {
    const start = Math.max(d.start, from);
    const end = Math.min(d.end, to);
    if (end <= start) continue;
    const value = combined.slice(start, end);
    const replacement = classOf(d.type) === "direct" ? tokens.tokenFor(d.type, value) : generalize(d.type, value, level);
    const kept = combined.slice(cursor, start);
    text += kept + replacement;
    tripwireView += `${kept} `;
    cursor = end;
  }
  const rest = combined.slice(cursor, to);
  return { text: text + rest, tripwireView: tripwireView + rest };
}

const LABEL = "[\\p{L}\\p{N}](?:[\\p{L}\\p{M}\\p{N}-]{0,61}[\\p{L}\\p{M}\\p{N}])?";
/** At least two labels, the last one starting with a letter, so no IP address. Unicode names are allowed. */
const HOSTNAME_RE = new RegExp(`^(?=.{1,253}$)(?:${LABEL}\\.)+(?=\\p{L})${LABEL}$`, "u");

/** The domain is stored as it is, so anything else a malformed address has after its `@` is dropped. */
function domainOf(address: string): string {
  const at = address.lastIndexOf("@");
  const domain = at < 0 ? "" : address.slice(at + 1).trim().toLowerCase();
  return HOSTNAME_RE.test(domain) ? domain : "";
}

function sanitizeAddress(a: Address, tokens: ThreadTokens, orgDomains: readonly string[]): SanitizedAddress {
  const name = a.name?.trim();
  const personToken = name ? tokens.tokenFor("PERSON", name) : null;
  const emailToken = tokens.tokenFor("EMAIL", a.email);
  const domain = domainOf(a.email);
  return {
    display: markSanitized(personToken ? `${personToken} <${emailToken}>` : emailToken),
    domain,
    internal: domain !== "" && orgDomains.includes(domain),
  };
}

/** Appends the draft's new entries to `target` in order, reproducing the draft's numbering exactly. */
function commitTokens(target: ThreadTokens, draft: ThreadTokens): void {
  const known = target.entries().length;
  for (const e of draft.entries().slice(known)) target.tokenFor(e.type, e.value);
}

function assertDetectors(detectors: readonly unknown[]): asserts detectors is readonly Detector[] {
  if (!Array.isArray(detectors) || detectors.length === 0) throw new Error("createSanitizer needs at least one detector");
  detectors.forEach((d: unknown, i) => {
    const ok =
      typeof d === "object" &&
      d !== null &&
      typeof (d as Partial<Detector>).name === "string" &&
      typeof (d as Partial<Detector>).detect === "function";
    if (!ok) throw new Error(`createSanitizer: detector at index ${i} is malformed`);
  });
}

/** The only producer of SanitizedEmail. Fails closed on invalid input, any detector error or timeout, or a tripwire hit. */
export function createSanitizer(detectorList: Detector[], options: SanitizerOptions): Sanitizer {
  assertDetectors(detectorList);
  const detectors = [...detectorList];
  const opts = OptionsSchema.parse(options);
  detectDirectPatterns("", opts.defaultPhoneCountry); // throws now on an unsupported country
  const allowlist = new Set(opts.allowlist.map(fold));

  return {
    async sanitize(input, tokens) {
      const parsed = RawEmailSchema.safeParse(input);
      if (!parsed.success) {
        return { ok: false, reason: "invalid_input", detail: parsed.error.issues[0]?.path.join(".") ?? "" };
      }
      const email = parsed.data;
      const combined = email.subject + SEPARATOR + email.text;
      const chunks = Math.max(1, contextualChunks(combined).length);
      const timeoutMs = Math.min(opts.detectorTimeoutMs * chunks, MAX_TIMER_MS);
      const outcomes = await Promise.all(detectors.map((d) => runDetector(d, combined, timeoutMs)));
      const detectionLists: Detection[][] = [];
      let timedOut: string | undefined;
      for (const [i, outcome] of outcomes.entries()) {
        const name = detectors[i]?.name ?? "";
        if (outcome.kind === "failed") return { ok: false, reason: "detector_failed", detail: name };
        if (outcome.kind === "timeout") timedOut ??= name;
        else detectionLists.push(outcome.detections);
      }
      if (timedOut !== undefined) return { ok: false, reason: "detector_timeout", detail: timedOut };

      const participants = [email.from, ...email.to, ...email.cc];
      const found = [
        ...headerDetections(participants, combined),
        ...detectionLists.flat(),
      ];
      const detections = mergeDetections(found.filter((d) => !allowlist.has(fold(combined.slice(d.start, d.end)))));

      // Everything from here to the commit is synchronous, so no other sanitize call can touch
      // `tokens` in between. Tokens are minted on a draft and committed only on success.
      const draft = ThreadTokens.fromJSON(tokens.toJSON());
      const address = (a: Address) => sanitizeAddress(a, draft, opts.orgDomains);
      const from = address(email.from);
      const to = email.to.map(address);
      const cc = email.cc.map(address);
      const bodyStart = email.subject.length + SEPARATOR.length;
      const subject = rewrite(combined, 0, email.subject.length, detections, draft, opts.level);
      const text = rewrite(combined, bodyStart, combined.length, detections, draft, opts.level);

      for (const part of [subject, text]) {
        const hit = detectDirectPatterns(part.tripwireView, opts.defaultPhoneCountry)[0];
        if (hit) return { ok: false, reason: "tripwire", detail: hit.type };
      }

      commitTokens(tokens, draft);
      return {
        ok: true,
        detections,
        email: {
          mailboxId: email.mailboxId,
          messageId: email.messageId,
          threadId: email.threadId,
          from,
          to,
          cc,
          subject: markSanitized(subject.text),
          text: markSanitized(text.text),
          receivedAt: email.receivedAt,
          labels: [...email.labels],
        },
      };
    },
  };
}
