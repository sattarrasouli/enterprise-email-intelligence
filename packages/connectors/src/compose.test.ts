import { describe, expect, it } from "vitest";
import { composeMessage, DIGEST_HEADER, digestMark, isOwnDigest } from "./compose.js";
import { parseGmailMessage } from "./parse.js";

const parse = (raw: string) =>
  parseGmailMessage("box", { id: "1", threadId: "t", labelIds: [], internalDate: "0", raw });
const decode = (raw: string) => Buffer.from(raw, "base64url").toString();

describe("composeMessage", () => {
  it("round-trips accents, long subjects and line breaks", async () => {
    const subject = `Però è così: ${"perché ".repeat(30)}`.trim();
    const text = `Buongiorno Niccolò,\n\n${"è vero ".repeat(200)}\nCiao`;
    const mail = await parse(composeMessage({ to: "Ada <ada@b.example>", subject, text }));
    expect(mail).toMatchObject({ subject, to: [{ name: "Ada", email: "ada@b.example" }] });
    expect(mail.text.replace(/\s+/g, " ")).toBe(text.replace(/\s+/g, " "));
  });

  it("links the reply to its thread", () => {
    const raw = decode(composeMessage({ to: "a@b.example", subject: "Re: x", text: "", inReplyTo: "<2@x>", references: "<1@x>" }));
    expect(raw).toContain("In-Reply-To: <2@x>\r\n");
    expect(raw).toContain("References: <1@x>\r\n <2@x>\r\n");
  });

  it("does not let a value add headers", () => {
    const raw = decode(composeMessage({ to: "a@b.example\r\nBcc: evil@x.example", subject: "x\nBcc: evil@x.example", text: "" }));
    expect(raw).not.toMatch(/^Bcc:/m);
  });
});

describe("isOwnDigest", () => {
  const key = Buffer.alloc(32, 1);
  const digest = (mark: string, text = "") =>
    composeMessage({ to: "a@b.example", subject: "Digest", text, headers: { [DIGEST_HEADER]: mark } });

  it("accepts only our own mark for this mailbox, and only in the header", () => {
    expect(isOwnDigest(digest(digestMark(key, "box")), key, "box")).toBe(true);
    expect(isOwnDigest(digest(digestMark(key, "other")), key, "box")).toBe(false);
    expect(isOwnDigest(digest("0".repeat(64)), key, "box")).toBe(false);
    const inBody = Buffer.from(`To: a@b.example\r\n\r\n${DIGEST_HEADER}: ${digestMark(key, "box")}\r\n`).toString("base64url");
    expect(isOwnDigest(inBody, key, "box")).toBe(false);
  });
});
