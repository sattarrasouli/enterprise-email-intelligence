import { type Address, type RawEmail, RawEmailSchema } from "@eei/core";
import { convert, type HtmlToTextOptions } from "html-to-text";
import { finished } from "node:stream/promises";
import {
  type AddressObject,
  type AttachmentStream,
  type EmailAddress,
  MailParser,
  type MessageText,
} from "mailparser";
import { z } from "zod";
import { ConnectorError } from "./errors.js";
import { cleanText, stripNul } from "./text.js";

const GmailMessageSchema = z.object({
  id: z.string(),
  threadId: z.string(),
  labelIds: z.array(z.string()),
  /** Milliseconds since the epoch, as a decimal string. */
  internalDate: z.string().regex(/^\d+$/),
  /** The whole RFC 822 message, base64url. */
  raw: z.string(),
});
export type GmailMessage = z.infer<typeof GmailMessageSchema>;

const UNKNOWN_EMAIL = "unknown@invalid";

const block = (selector: string) => ({
  selector,
  format: "block",
  options: { leadingLineBreaks: 1, trailingLineBreaks: 1 },
});
const heading = (selector: string) => ({ selector, options: { uppercase: false } });

/** No wrapping or upper-casing, and one line per table cell, so names and numbers stay intact. */
const HTML_OPTIONS: HtmlToTextOptions = {
  wordwrap: false,
  // Convert the whole document: concatenated HTML parts can have content outside <body>.
  baseElements: { selectors: [] },
  selectors: [
    { selector: "head", format: "skip" },
    { selector: "img", format: "skip" },
    { selector: "a", options: { hideLinkHrefIfSameAsText: true } },
    ...["h1", "h2", "h3", "h4", "h5", "h6"].map(heading),
    ...["tr", "td", "th"].map(block),
  ],
};

/** The parts of MailParser's internal MIME tree that are read here; its typings leave them out. */
type MimeNode = { contentType: string; textContent?: string; children: MimeNode[] };
type ParserInternals = { tree: MimeNode; getTextContent(): MessageText };

const hasPlainText = (node: MimeNode): boolean =>
  (node.contentType === "text/plain" && !!node.textContent?.trim()) || node.children.some(hasPlainText);

/**
 * Turns every HTML part that no plain text alternative covers into a plain text part, so MailParser
 * keeps it in document order. Attachments have no `textContent` and are never touched.
 */
function convertUncoveredHtml(node: MimeNode, covered = false): void {
  const skip = covered || (node.contentType === "multipart/alternative" && hasPlainText(node));
  if (!skip && node.contentType === "text/html" && node.textContent) {
    node.contentType = "text/plain";
    node.textContent = convert(node.textContent, HTML_OPTIONS);
  }
  for (const child of node.children) convertUncoveredHtml(child, skip);
}

type AttachmentMeta = { filename: string | undefined; contentType: string };

/**
 * `simpleParser` cannot choose the HTML conversion part by part (its own only runs beside some text
 * parts, and wraps lines), so this drives MailParser itself. Attachment content is discarded unread.
 */
async function readMime(raw: Buffer) {
  const parser = new MailParser({ skipHtmlToText: true, skipTextToHtml: true, checksumAlgo: false });
  const internals = parser as unknown as ParserInternals;
  const assemble = internals.getTextContent.bind(parser);
  internals.getTextContent = () => {
    convertUncoveredHtml(internals.tree);
    return assemble();
  };

  let text = "";
  const attachments: AttachmentMeta[] = [];
  parser.end(raw);
  for await (const data of parser as AsyncIterable<AttachmentStream | MessageText>) {
    if (data.type === "text") {
      text = data.text ?? "";
    } else {
      attachments.push({ filename: data.filename, contentType: data.contentType });
      await finished(data.content.resume());
      data.release?.();
    }
  }
  const { subject, from, to, cc } = parser;
  return { subject, from, to, cc, text: text.trim(), attachments };
}

const flatten = (entries: readonly EmailAddress[]): EmailAddress[] =>
  entries.flatMap((e) => (e.group ? flatten(e.group) : [e]));

/** An entry with a name but no address is kept, so the name is still known to the PII detectors. */
function addresses(header: AddressObject | AddressObject[] | undefined): Address[] {
  const entries = flatten([header ?? []].flat().flatMap((h) => h.value));
  return entries.flatMap((entry) => {
    const name = stripNul(entry.name).trim();
    const email = stripNul(entry.address ?? "").trim();
    if (!name && !email) return [];
    return [{ ...(name ? { name } : {}), email: email || UNKNOWN_EMAIL }];
  });
}

const oneLine = (s: string): string => stripNul(s).replace(/[\p{Cc}\u2028\u2029]+/gu, " ").trim();

function attachmentLine({ filename, contentType }: AttachmentMeta): string {
  // `_` is a word character to name matching, which would hide "Marco_Rossi" from it.
  const name = oneLine((filename ?? "").replaceAll("_", " "));
  return `Attachment: ${name || "unnamed"} (${oneLine(contentType)})`;
}

async function toRawEmail(mailboxId: string, input: GmailMessage): Promise<RawEmail> {
  const m = GmailMessageSchema.parse(input);
  const mail = await readMime(Buffer.from(m.raw, "base64url"));
  const text = [cleanText(mail.text), ...mail.attachments.map(attachmentLine)];
  return RawEmailSchema.parse({
    mailboxId: stripNul(mailboxId),
    messageId: stripNul(m.id),
    threadId: stripNul(m.threadId),
    from: addresses(mail.from)[0] ?? { email: UNKNOWN_EMAIL },
    to: addresses(mail.to),
    cc: addresses(mail.cc),
    subject: cleanText(mail.subject ?? ""),
    text: text.filter(Boolean).join("\n"),
    receivedAt: new Date(Number(m.internalDate)).toISOString(),
    labels: m.labelIds.map(stripNul),
  });
}

/** Parses in memory only. Every failure becomes `ConnectorError("parse_failed")`, without content. */
export async function parseGmailMessage(mailboxId: string, m: GmailMessage): Promise<RawEmail> {
  try {
    return await toRawEmail(mailboxId, m);
  } catch {
    throw new ConnectorError("parse_failed");
  }
}
