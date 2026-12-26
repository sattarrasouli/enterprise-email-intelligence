import { type Address, type RawEmail, RawEmailSchema } from "@eei/core";
import { convert, type HtmlToTextOptions } from "html-to-text";
import { type AddressObject, type EmailAddress, type ParsedMail, simpleParser } from "mailparser";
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

function body(mail: ParsedMail): string {
  if (mail.text?.trim()) return mail.text;
  return mail.html ? convert(mail.html, HTML_OPTIONS) : "";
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

function attachmentLine({ filename, contentType }: ParsedMail["attachments"][number]): string {
  // `_` is a word character to name matching, which would hide "Marco_Rossi" from it.
  const name = oneLine((filename ?? "").replaceAll("_", " "));
  return `Attachment: ${name || "unnamed"} (${oneLine(contentType)})`;
}

async function toRawEmail(mailboxId: string, input: GmailMessage): Promise<RawEmail> {
  const m = GmailMessageSchema.parse(input);
  const mail = await simpleParser(Buffer.from(m.raw, "base64url"), {
    skipHtmlToText: true,
    skipTextToHtml: true,
    skipImageLinks: true,
  });
  const text = [cleanText(body(mail)), ...mail.attachments.map(attachmentLine)];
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
