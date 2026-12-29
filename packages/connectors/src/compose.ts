import { createHmac, timingSafeEqual } from "node:crypto";

export interface OutgoingMessage {
  /** Header values as they are, for example the sender's own `Reply-To`. Line breaks are removed. */
  to: string;
  from?: string;
  subject: string;
  text: string;
  /** `Message-ID` of the message answered, and that message's own `References`. */
  inReplyTo?: string | undefined;
  references?: string | undefined;
  /** Extra headers; names must be plain header names. */
  headers?: Record<string, string>;
}

/** Without this a value could add headers of its own, such as a hidden recipient. */
const oneLine = (value: string): string => value.replace(/[\p{Cc}\u2028\u2029]+/gu, " ").trim();

/** RFC 2047. An encoded word holds at most 75 characters, so 45 bytes. */
function encodeHeader(value: string): string {
  const line = oneLine(value);
  if (/^[\x20-\x7e]*$/.test(line) && !line.includes("=?") && line.length <= 900) return line;
  const words: string[] = [];
  let chunk = "";
  for (const char of line) {
    if (Buffer.byteLength(chunk + char) > 45) {
      words.push(chunk);
      chunk = "";
    }
    chunk += char;
  }
  words.push(chunk);
  return words.map((word) => `=?UTF-8?B?${Buffer.from(word).toString("base64")}?=`).join("\r\n ");
}

/** A plain text message as base64url, the form the Gmail API takes. */
export function composeMessage(m: OutgoingMessage): string {
  const references = [m.references, m.inReplyTo].filter((id) => id !== undefined).join(" ");
  const headers: [string, string | undefined][] = [
    ["From", m.from && oneLine(m.from)],
    ["To", oneLine(m.to)],
    ["Subject", encodeHeader(m.subject)],
    ["In-Reply-To", m.inReplyTo && oneLine(m.inReplyTo)],
    // Folded at the spaces: a long thread would exceed the line limit of 998 characters.
    ["References", references && oneLine(references).split(" ").join("\r\n ")],
    ["MIME-Version", "1.0"],
    ["Content-Type", "text/plain; charset=utf-8"],
    ["Content-Transfer-Encoding", "base64"],
    ...Object.entries(m.headers ?? {}).map(([name, value]): [string, string] => [name, oneLine(value)]),
  ];
  const head = headers.flatMap(([name, value]) => (value ? [`${name}: ${value}`] : []));
  const body = Buffer.from(m.text.replace(/\r?\n/g, "\r\n")).toString("base64").replace(/.{76}/g, "$&\r\n");
  return Buffer.from(`${head.join("\r\n")}\r\n\r\n${body}\r\n`).toString("base64url");
}

/** Marks our own digest, so that it is not read back in as new mail. Others cannot make a valid one. */
export const DIGEST_HEADER = "X-EEI-Digest";

export const digestMark = (key: Buffer, mailboxId: string): string =>
  createHmac("sha256", key).update(`digest:${mailboxId}`).digest("hex");

export function isOwnDigest(raw: string, key: Buffer, mailboxId: string): boolean {
  const [head = ""] = Buffer.from(raw, "base64url").toString("latin1").split(/\r?\n\r?\n/, 1);
  const mark = new RegExp(`^${DIGEST_HEADER}: ([0-9a-f]{64})\\r?$`, "im").exec(head)?.[1];
  return mark !== undefined && timingSafeEqual(Buffer.from(mark), Buffer.from(digestMark(key, mailboxId)));
}
