import { composeMessage, DIGEST_HEADER, digestMark } from "@eei/connectors";
import { sanitized, type SanitizedText, truncateSanitized } from "@eei/core";
import {
  type Digest,
  type DigestItem,
  getLatestDigest,
  insertDigest,
  listForDigest,
  loadTokens,
  type MailboxRef,
  markDigestDelivered,
  openDigest,
  withOrg,
} from "@eei/db";
import { type CategoryHint, type DigestNote, type ResolvedModel, writeDigest } from "@eei/llm";
import { checkGenerated, rehydrate, retoken, ThreadTokens } from "@eei/pii";
import { type AccessDeps, type OpenedMailbox, openActiveMailbox, withGmail } from "./mailbox-access.js";
import { type ModelTaskDeps, runModelTask } from "./model-task.js";
import { toSafeError } from "./safe-error.js";

export interface DigestDeps extends AccessDeps, ModelTaskDeps {
  /** Writes the opening. Without it, or if it fails, the digest is only the list. */
  model?: ResolvedModel | undefined;
  categories?: readonly CategoryHint[];
  /** Off: digests are written but not put into the inbox. */
  deliver: boolean;
  defaultPhoneCountry: string;
  now(): Date;
}

export type DigestOutcome = "not_due" | "empty" | "written" | "delivered";

const MAX_ITEMS = 30;
const MAX_OVERVIEW = 1500;
const DAY_MS = 24 * 3_600_000;
/** After a longer pause, older mail is no longer news. */
const MAX_WINDOW_MS = 7 * DAY_MS;

/** The date and time on the owner's clock, as `YYYY-MM-DD` and `HH:MM`. */
export function localTime(at: Date, timeZone: string): { day: string; time: string } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(at);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return { day: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}` };
}

/** Writes today's digest once its time has come, and puts it into the owner's inbox. Safe to call often. */
export async function runDigest(deps: DigestDeps, ref: MailboxRef): Promise<DigestOutcome> {
  try {
    const opened = await openActiveMailbox(deps, ref);
    if (!opened) return "not_due";
    const { settings } = opened.mailbox;
    const now = deps.now();
    const { day, time } = localTime(now, settings.timeZone);
    if (!settings.digest || time < settings.digestTime) return "not_due";

    const latest = await withOrg(deps.db, ref.orgId, (tx) => getLatestDigest(tx, ref.mailboxId));
    // Later than today: the owner has moved to another time zone.
    const isNew = !latest || latest.day < day;
    if (isNew) await createDigest(deps, ref, opened, day, now, latest);
    return await deliver(deps, ref, opened, day, isNew);
  } catch (error) {
    throw toSafeError(error);
  }
}

async function createDigest(
  deps: DigestDeps,
  ref: MailboxRef,
  { mailbox, dataKey }: OpenedMailbox,
  day: string,
  now: Date,
  latest: Digest | null,
): Promise<void> {
  const { mailboxId } = ref;
  const from = latest
    ? new Date(Math.max(latest.coveredUntil.getTime(), now.getTime() - MAX_WINDOW_MS))
    : new Date(now.getTime() - DAY_MS);
  // Every thread has its own `[PERSON_1]`, so the texts move to one set of tokens for the whole digest.
  const tokens = new ThreadTokens();
  const items = await withOrg(deps.db, ref.orgId, async (tx) => {
    const threads = new Map<string, ThreadTokens>();
    const found: DigestItem[] = [];
    for (const { threadId, ...item } of await listForDigest(tx, mailboxId, from, now, MAX_ITEMS)) {
      let own = threads.get(threadId);
      if (!own) threads.set(threadId, (own = await loadTokens(tx, mailboxId, threadId, dataKey)));
      found.push({ ...item, summary: retoken(item.summary, own, tokens) });
    }
    return found;
  });
  const overview = items.length > 0 ? await writeOverview(deps, ref, items, mailbox.settings.language) : null;
  await withOrg(deps.db, ref.orgId, (tx) =>
    insertDigest(tx, { mailboxId, day, overview, items, coveredUntil: now }, tokens, dataKey),
  );
}

async function writeOverview(
  deps: DigestDeps,
  ref: MailboxRef,
  items: DigestItem[],
  language: "en" | "it",
): Promise<SanitizedText | null> {
  const { model } = deps;
  if (!model) return null;
  const notes = items.map(
    (item): DigestNote => ({
      priority: item.priority,
      category: CATEGORY_NOTE[item.category] ?? deps.categories?.find((c) => c.id === item.category)?.name ?? sanitized`other`,
      summary: item.summary,
      needsReply: item.needsReply,
    }),
  );
  try {
    const text = await runModelTask(deps, { ...ref, task: "digest" }, model, (o) => writeDigest(model, notes, language, o));
    return truncateSanitized(checkGenerated(text.trim(), deps.defaultPhoneCountry), MAX_OVERVIEW);
  } catch (error) {
    // The list is what matters, and it is due now.
    if (toSafeError(error).code.startsWith("llm_")) return null;
    throw error;
  }
}

const CATEGORY_NOTE: Record<string, SanitizedText> = {
  customer_request: sanitized`customer request`,
  sales: sanitized`sales`,
  billing: sanitized`billing`,
  scheduling: sanitized`scheduling`,
  legal: sanitized`legal`,
  recruiting: sanitized`recruiting`,
  internal: sanitized`internal`,
  notification: sanitized`notification`,
  newsletter: sanitized`newsletter`,
  personal: sanitized`personal`,
};

async function deliver(
  deps: DigestDeps,
  ref: MailboxRef,
  { mailbox, dataKey }: OpenedMailbox,
  day: string,
  isNew: boolean,
): Promise<DigestOutcome> {
  const undelivered = isNew ? "written" : "not_due";
  const opened = await withOrg(deps.db, ref.orgId, (tx) => openDigest(tx, ref.mailboxId, day, dataKey));
  if (!opened) return "not_due";
  const { digest, tokens } = opened;
  if (digest.items.length === 0) return isNew ? "empty" : "not_due";
  if (digest.providerMessageId !== null || !tokens || !deps.deliver || !mailbox.canModify) return undelivered;

  const { subject, text } = formatDigest(digest, mailbox.settings.language);
  const raw = composeMessage({
    from: `Email digest <${mailbox.email}>`,
    to: mailbox.email,
    subject,
    text: rehydrate(text, tokens),
    headers: { [DIGEST_HEADER]: digestMark(dataKey, ref.mailboxId) },
  });
  const { messageId } = await withGmail(deps, ref, mailbox, (gmail) => gmail.insertMessage(raw, ["INBOX", "UNREAD"]));
  await withOrg(deps.db, ref.orgId, (tx) => markDigestDelivered(tx, digest.id, messageId));
  return "delivered";
}

const WORDS = {
  en: {
    subject: "Your email digest", reply: "needs a reply",
    priority: { 1: "Today", 2: "This week", 3: "Can wait", 4: "For information" },
  },
  it: {
    subject: "Il tuo riepilogo email", reply: "attende risposta",
    priority: { 1: "Oggi", 2: "Questa settimana", 3: "Può aspettare", 4: "Per informazione" },
  },
} as const;

/** Still with tokens. */
export function formatDigest(digest: Digest, language: "en" | "it"): { subject: string; text: string } {
  const words = WORDS[language];
  const sections = ([1, 2, 3, 4] as const).flatMap((priority) => {
    const items = digest.items.filter((item) => item.priority === priority);
    if (items.length === 0) return [];
    const lines = items.map((item) => `- ${item.summary}${item.needsReply ? ` (${words.reply})` : ""}`);
    return [`${words.priority[priority]}\n${lines.join("\n")}`];
  });
  return {
    subject: `${words.subject} ${digest.day}`,
    text: [...(digest.overview ? [digest.overview] : []), ...sections].join("\n\n"),
  };
}
