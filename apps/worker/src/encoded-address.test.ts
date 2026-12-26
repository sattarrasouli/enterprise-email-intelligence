import { parseGmailMessage } from "@eei/connectors";
import { createPatternDetector, createSanitizer, ThreadTokens } from "@eei/pii";
import { describe, expect, it } from "vitest";

// Every person and address here is invented.
const ADDRESS = "mario.rossi@gmail.com";
const BASE64 = Buffer.from(ADDRESS).toString("base64url");
const HEX = Buffer.from(ADDRESS).toString("hex");
const EVERY_CHAR = [...Buffer.from(ADDRESS)].map((b) => `%${b.toString(16)}`).join("");

const sanitizer = createSanitizer([createPatternDetector({ defaultPhoneCountry: "IT" })], {
  level: "standard",
  detectorTimeoutMs: 5000,
  defaultPhoneCountry: "IT",
  orgDomains: [],
  allowlist: [],
});

/** Parses and sanitizes a mail whose sender and recipient are not the person in the content. */
async function process(type: "plain" | "html", body: string, subject = "News") {
  const mime = ["From: news@shop.example", "To: owner@acme.example", `Subject: ${subject}`];
  const raw = [...mime, `Content-Type: text/${type}; charset=utf-8`, "", body].join("\r\n");
  const email = await parseGmailMessage("box", {
    id: "m1",
    threadId: "t1",
    labelIds: ["INBOX"],
    internalDate: "1767323045000",
    raw: Buffer.from(raw).toString("base64url"),
  });
  const result = await sanitizer.sanitize(email, new ThreadTokens());
  if (!result.ok) throw new Error(`${result.reason} ${result.detail}`);
  return result.email;
}

describe("addresses in links, from the raw mail to the stored text", () => {
  it.each([
    ["percent-encoded in a path", "plain", "Stop: https://news.example.com/unsubscribe/mario.rossi%40gmail.com"],
    ["percent-encoded twice", "plain", "https://news.example.com/unsubscribe/mario.rossi%2540gmail.com ok"],
    ["every character encoded", "plain", `https://news.example.com/u/${EVERY_CHAR} or ${EVERY_CHAR}`],
    ["in a path without a scheme", "plain", "www.news.example.com/u/mario.rossi%40gmail.com/stop"],
    ["base64 in a path", "plain", "https://news.example.com/unsub/bWFyaW8ucm9zc2lAZ21haWwuY29t"],
    ["base64 without a scheme", "plain", `www.news.example.com/u/${BASE64} news.example.com/u/${BASE64}`],
    ["base64 behind a prefix", "plain", `https://news.example.com/unsub/id-7_${BASE64}/x`],
    ["hex in a path", "plain", `https://news.example.com/unsub/${HEX}`],
    ["after a bracket the parser ends the URL at", "plain", "https://news.example.com/s?q=:)&email=mario.rossi%40gmail.com"],
    ["base64 after such a bracket", "plain", `https://news.example.com/s?q=a]&e=${BASE64}`],
    ["a whole URL encoded in another", "plain", "https://t.example/r/https%3A%2F%2Fx.example%2Fu%2Fmario.rossi%40gmail.com"],
    ["a bounce address", "plain", "bounce+7-mario.rossi=gmail.com@em.shop.example"],
    ["the same form in a path", "plain", "https://news.example.com/unsub/mario.rossi=gmail.com/x"],
    ["an HTML entity in plain text", "plain", "Write to mario.rossi&#64;gmail.com"],
    ["split by invisible characters", "plain", "Write to mario.\u200brossi\u200b@\u2060gm\u00adail\u200c.com"],
    ["an HTML link", "html", '<a href="https://news.example.com/u/mario.rossi%40gmail.com?t=1">Stop</a>'],
    ["a base64 HTML link", "html", '<a href="https://news.example.com/unsub/bWFyaW8ucm9zc2lAZ21haWwuY29t">Stop</a>'],
    ["a link without a scheme", "html", `<a href="//news.example.com/u/${BASE64}">a</a> <a href="/u/${BASE64}">b</a>`],
    ["a visible URL", "html", '<a href="https://t.example/1">https://news.example.com/u/mario.rossi%40gmail.com</a>'],
    ["an encoded mailto", "html", '<a href="mailto:mario.rossi%40gmail.com?subject=x">Write</a>'],
    ["a fully encoded mailto", "html", `<a href="mailto:${EVERY_CHAR}">Write</a>`],
  ] as const)("removes an address: %s", async (_name, type, body) => {
    const { subject, text } = await process(type, body);
    expect(subject).toBe("News");
    expect(text).not.toMatch(/mario|rossi|gmail/i);
    expect(text).not.toContain(BASE64.slice(0, 8));
    expect(text).not.toContain(HEX.slice(0, 8));
    expect(text).not.toMatch(/%[0-9a-f]{2}/i);
  });

  it("removes an address from the ends of a search URL cut at a smiley", async () => {
    const { text } = await process("plain", "see https://shop.example/s?q=:)&email=marco%40x.example now");
    expect(text).toBe("see [URL_1] now");
  });

  it("removes encoded addresses from the subject", async () => {
    const url = "https://news.example.com/u/";
    const { subject } = await process("plain", "x", `a mario.rossi%40gmail.com b ${url}${BASE64} c ${BASE64}`);
    expect(subject).toBe("a [EMAIL_3] b [URL_1] c [EMAIL_4]");
  });

  it("keeps the site of a link and the visible text", async () => {
    const { text } = await process(
      "html",
      '<a href="https://news.example.com/u/mario.rossi%40gmail.com?t=1">Stop</a> ' +
        '<a href="https://shop.example/a?u=1">https://shop.example/offers/spring</a>',
    );
    expect(text).toBe("Stop [https://news.example.com] [https://shop.example/offers/spring]");
  });
});
