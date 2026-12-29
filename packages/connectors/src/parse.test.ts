import { RawEmailSchema } from "@eei/core";
import { describe, expect, it } from "vitest";
import { ConnectorError } from "./errors.js";
import { type GmailMessage, parseGmailMessage } from "./parse.js";

const mime = (...lines: string[]): string => lines.join("\r\n");

const message = (source: string, over: Partial<GmailMessage> = {}): GmailMessage => ({
  id: "m1",
  threadId: "t1",
  labelIds: ["INBOX"],
  internalDate: String(Date.UTC(2026, 11, 20, 10)),
  raw: Buffer.from(source).toString("base64url"),
  ...over,
});

const parse = (...lines: string[]) => parseGmailMessage("box1", message(mime(...lines)));

const HEADERS = [
  "From: Marco Rossi <marco.rossi@example.com>",
  "To: Giulia Bianchi <giulia@example.org>",
  "Subject: Colloquio",
  "MIME-Version: 1.0",
];

const part = (boundary: string, type: string, body: string, ...headers: string[]): string[] => [
  `--${boundary}`,
  `Content-Type: ${type}`,
  ...headers,
  "",
  body,
];

const withAttachments = (...parts: string[][]) =>
  parse(
    ...HEADERS,
    "Content-Type: multipart/mixed; boundary=mix",
    "",
    ...part("mix", "text/plain; charset=utf-8", "In allegato."),
    ...parts.flat(),
    "--mix--",
    "",
  );

describe("parseGmailMessage", () => {
  it("builds a RawEmail", async () => {
    const email = await parse(...HEADERS, "", "Ciao Giulia");
    expect(RawEmailSchema.parse(email)).toEqual({
      mailboxId: "box1",
      messageId: "m1",
      threadId: "t1",
      from: { name: "Marco Rossi", email: "marco.rossi@example.com" },
      to: [{ name: "Giulia Bianchi", email: "giulia@example.org" }],
      cc: [],
      subject: "Colloquio",
      text: "Ciao Giulia",
      receivedAt: "2026-12-20T10:00:00.000Z",
      labels: ["INBOX"],
    });
  });

  it("prefers text/plain over text/html", async () => {
    const email = await parse(
      ...HEADERS,
      "Content-Type: multipart/alternative; boundary=alt",
      "",
      ...part("alt", "text/plain", "plain body"),
      ...part("alt", "text/html", "<p>html body</p>"),
      "--alt--",
      "",
    );
    expect(email.text).toBe("plain body");
  });

  it("converts HTML-only mail to text", async () => {
    const email = await parse(
      ...HEADERS,
      "Content-Type: text/html; charset=utf-8",
      "",
      "<html><head><title>Titolo</title><style>p { color: red }</style></head><body>",
      "<h1>Ciao Giulia</h1><script>var secret = 1;</script>",
      '<img src="https://x.example/pixel.png" alt="pixel">',
      "<table><tr><th>Nome</th><td>Anna Verdi</td><td>+39 333 123 4567</td></tr></table>",
      '<p><a href="https://x.example/cv?id=42">il mio profilo</a></p>',
      '<p><a href="mailto:anna@example.net">anna@example.net</a></p>',
      `<p>${"parola ".repeat(30)}</p>`,
      "</body></html>",
    );
    expect(email.text).toContain("Ciao Giulia");
    expect(email.text).not.toMatch(/<|color|secret|pixel|Titolo/);
    expect(email.text).toMatch(/Nome\n+Anna Verdi\n+\+39 333 123 4567/);
    expect(email.text).toContain("il mio profilo [https://x.example]");
    expect(email.text.match(/anna@example\.net/g)).toHaveLength(1);
    expect(email.text).toContain("parola ".repeat(30).trim());
  });

  it("converts HTML-only alternative mail, including content outside <body>", async () => {
    const email = await parse(
      ...HEADERS,
      "Content-Type: multipart/alternative; boundary=alt",
      "",
      ...part("alt", "text/plain", "   "),
      ...part("alt", "text/html", "<div>Prima</div><body><p>Dopo</p></body>"),
      "--alt--",
      "",
    );
    expect(email.text).toMatch(/^Prima\n+Dopo$/);
  });

  const mixed = (...parts: string[][]) =>
    parse(...HEADERS, "Content-Type: multipart/mixed; boundary=mix", "", ...parts.flat(), "--mix--", "");

  const HTML =
    '<style>p { color: red }</style><script>var secret = 1;</script><h1>Offerta</h1>' +
    '<img src="https://x.example/pixel.png" alt="pixel"><p><a href="https://x.example/cv?id=1">profilo</a></p>';
  const footer = part("mix", "text/plain", "Lista di discussione");

  it("keeps an HTML body next to a plain text footer, in document order", async () => {
    const email = await mixed(part("mix", "text/html", HTML), footer);
    expect(email.text).toMatch(/^Offerta\n+profilo \[https:\/\/x\.example\]\n+Lista di discussione$/);
    expect(email.text).not.toMatch(/<|color|secret|pixel/);
  });

  it("keeps an HTML body inside an alternative that has no plain text", async () => {
    const email = await mixed(
      [
        "--mix",
        "Content-Type: multipart/alternative; boundary=alt",
        "",
        ...part("alt", "text/html", HTML),
        "--alt--",
      ],
      footer,
    );
    expect(email.text.replace(/\n+/g, "\n")).toBe("Offerta\nprofilo [https://x.example]\nLista di discussione");
  });

  it.each(["text/html", "multipart/related"])(
    "takes the plain alternative and the footer, not the HTML version (HTML in %s)",
    async (wrapper) => {
      const html = part("alt", "text/html", "<p>versione HTML</p>");
      const related = [
        "--alt",
        "Content-Type: multipart/related; boundary=rel",
        "",
        ...part("rel", "text/html", "<p>versione HTML</p>"),
        "--rel--",
      ];
      const email = await mixed(
        [
          "--mix",
          "Content-Type: multipart/alternative; boundary=alt",
          "",
          ...part("alt", "text/plain", "versione semplice"),
          ...(wrapper === "text/html" ? html : related),
          "--alt--",
        ],
        footer,
      );
      expect(email.text).toMatch(/^versione semplice\n+Lista di discussione$/);
    },
  );

  it("never puts the content of attached text files into the text", async () => {
    const email = await withAttachments(
      part("mix", "text/plain", "SEGRETO uno", 'Content-Disposition: attachment; filename="note.txt"'),
      part("mix", "text/html", "<p>SEGRETO due</p>", 'Content-Disposition: attachment; filename="page.html"'),
    );
    expect(email.text).toBe("In allegato.\nAttachment: note.txt (text/plain)\nAttachment: page.html (text/html)");
  });

  const html = async (body: string) =>
    (await parse(...HEADERS, "Content-Type: text/html; charset=utf-8", "", body)).text;
  const PIXEL = '<a href="https://t.example/x?u=1"><img src="p.png"></a>';

  it.each([
    [`${PIXEL}Marco Rossi ha scritto`, "[https://t.example]Marco Rossi ha scritto"],
    [`${PIXEL}<span>marco.rossi@example.com</span> ok`, "[https://t.example]marco.rossi@example.com ok"],
    ['<a href="https://x.example/a?u=1">Apri</a>Marco Rossi', "Apri [https://x.example]Marco Rossi"],
    ['<a href="https://t.example/x"><img src="p.png"></a>Marco Rossi', "[https://t.example]Marco Rossi"],
    ['<a href="https://x.example/a?n=Marco Rossi&t=+39 333 1234567">profilo</a>', "profilo [https://x.example]"],
    ['<a href="https://x.example/a?u=1">https://x.example/a?u=1</a>Marco Rossi', "[https://x.example/a]Marco Rossi"],
    [
      '<a href="https://t.example/c?u=1">www.x.example/a?u=2</a>Marco Rossi',
      "[www.x.example/a] [https://t.example]Marco Rossi",
    ],
    [`Marco Rossi${PIXEL}`, "Marco Rossi [https://t.example]"],
    ['Marco Rossi<a href="https://x.example/a?u=1">https://x.example/a?u=1</a> ok', "Marco Rossi [https://x.example/a] ok"],
    ['Marco Rossi<a href="https://x.example/a#f">Apri</a>', "Marco Rossi Apri [https://x.example]"],
    ['Scrivi a <a href="mailto:anna@x.example?subject=Ciao Marco">Anna</a>Rossi', "Scrivi a Anna [anna@x.example]Rossi"],
    ['<a href="mailto:anna@x.example?subject=a">anna@x.example</a>Marco', "[anna@x.example]Marco"],
    ['<a href="tel:+39 333 1234567?x=segreto">Chiama</a>Marco', "Chiama [+39 333 1234567]Marco"],
    ['<a href="mailto:anna%2Bnews%40x.example?subject=a">Scrivi</a>', "Scrivi [anna+news@x.example]"],
    ['<a href="mailto:anna%40x.example%zz">Scrivi</a>', "Scrivi [anna@x.example%zz]"],
    ['<a href="tel:%2B39%20333%201234567">Chiama</a>', "Chiama [+39 333 1234567]"],
    ['<a href="HTTPS://anna@X.example:8443/a/b">Apri</a>', "Apri [https://x.example:8443]"],
    ['<a href="//x.example/a">Apri</a>', "Apri [https://x.example]"],
    ['<a href="https://">Apri</a>, <a href="/a/anna">qui</a>, <a href="skype:anna.verdi">chat</a>', "Apri, qui, chat"],
    ['<a href="#top">Su</a> e <a>niente</a>', "Su e niente"],
  ])("keeps the text around a link: %s", async (source, expected) => {
    expect(await html(source)).toBe(expected);
  });

  const inline = (type: string, disposition: string) =>
    part("mix", type, "FILE CONTENT", `Content-Disposition: ${disposition}`);

  it.each([
    ["text/plain", 'inline; filename="Marco_Rossi_note.txt"', "Marco Rossi note.txt"],
    ["text/html", 'inline; filename="page.html"', "page.html"],
    ["text/plain", "inline; filename*=utf-8''Niccol%C3%B2.txt", "Niccolò.txt"],
    ["text/plain", 'inline; filename=""', "unnamed"],
  ])("lists an inline %s file without its content (%s)", async (type, disposition, name) => {
    const email = await withAttachments(inline(type, disposition));
    expect(email.text).toBe(`In allegato.\nAttachment: ${name} (${type})`);
  });

  it("does not let an inline file stand in for the plain alternative", async () => {
    const email = await parse(
      ...HEADERS,
      "Content-Type: multipart/alternative; boundary=alt",
      "",
      ...part("alt", "text/plain", "FILE CONTENT", 'Content-Disposition: inline; filename="n.txt"'),
      ...part("alt", "text/html", "<p>corpo</p>"),
      "--alt--",
      "",
    );
    expect(email.text).toBe("corpo\nAttachment: n.txt (text/plain)");
  });

  it("treats a part with only a Content-Type name, and a root part with a filename, as body", async () => {
    const named = await withAttachments(part("mix", 'text/plain; name="x.txt"', "corpo", "Content-Disposition: inline"));
    expect(named.text).toMatch(/^In allegato\.\n+corpo$/);
    const root = await parse(...HEADERS, 'Content-Disposition: inline; filename="x.txt"', "", "corpo");
    expect(root.text).toBe("corpo");
  });

  it("decodes ISO-8859-1 quoted-printable", async () => {
    const email = await parse(
      ...HEADERS,
      "Content-Type: text/plain; charset=iso-8859-1",
      "Content-Transfer-Encoding: quoted-printable",
      "",
      "Perch=E9 no?",
    );
    expect(email.text).toBe("Perché no?");
  });

  it("uses internalDate, not the Date header", async () => {
    const email = await parse("Date: Mon, 01 Jan 2001 00:00:00 +0000", ...HEADERS, "", "x");
    expect(email.receivedAt).toBe("2026-12-20T10:00:00.000Z");
  });

  it("flattens address groups in To and Cc", async () => {
    const email = await parse(
      "From: marco@example.com",
      "To: Team: Anna Verdi <anna@example.com>, luca@example.com;, sara@example.com",
      "Cc: Board: Paolo Neri <paolo@example.com>;",
      "Cc: Undisclosed recipients:;",
      "",
      "x",
    );
    expect(email.from).toEqual({ email: "marco@example.com" });
    expect(email.to).toEqual([
      { name: "Anna Verdi", email: "anna@example.com" },
      { email: "luca@example.com" },
      { email: "sara@example.com" },
    ]);
    expect(email.cc).toEqual([{ name: "Paolo Neri", email: "paolo@example.com" }]);
  });

  it("accepts a message with no From", async () => {
    const email = await parse("Subject: x", "", "x");
    expect(email.from).toEqual({ email: "unknown@invalid" });
    expect(email.to).toEqual([]);
  });

  it("keeps the name of a sender without an address", async () => {
    const email = await parse('From: "Marco Rossi" <>', "", "x");
    expect(email.from).toEqual({ name: "Marco Rossi", email: "unknown@invalid" });
  });

  it("lists attachments as text without their content", async () => {
    const email = await withAttachments(
      part(
        "mix",
        "application/pdf",
        Buffer.from("CONTENUTO RISERVATO").toString("base64"),
        'Content-Disposition: attachment; filename="Marco_Rossi_CV.pdf"',
        "Content-Transfer-Encoding: base64",
      ),
    );
    expect(email.text).toBe("In allegato.\nAttachment: Marco Rossi CV.pdf (application/pdf)");
  });

  it("names unnamed attachments and collapses control characters in filenames", async () => {
    const email = await withAttachments(
      part("mix", "image/png", "x", "Content-Disposition: attachment"),
      part("mix", "text/csv", "a,b", "Content-Disposition: attachment; filename*=utf-8''Anna%0D%0AVerdi%09%00.csv"),
    );
    expect(email.text).toBe(
      "In allegato.\nAttachment: unnamed (image/png)\nAttachment: Anna Verdi .csv (text/csv)",
    );
  });

  it("keeps attachment lines after the length cut", async () => {
    const email = await parse(
      ...HEADERS,
      "Content-Type: multipart/mixed; boundary=mix",
      "",
      ...part("mix", "text/plain", "parola\r\n".repeat(10_000)),
      ...part("mix", "application/pdf", "x", 'Content-Disposition: attachment; filename="cv.pdf"'),
      "--mix--",
      "",
    );
    expect(email.text.length).toBeGreaterThan(48_000);
    expect(email.text.endsWith("parola\nAttachment: cv.pdf (application/pdf)")).toBe(true);
  });

  it("strips query strings from the subject and HTML-free text", async () => {
    const email = await parse("Subject: vedi https://x.example/a?u=anna", "", "(https://x.example/b?c=d)");
    expect(email.subject).toBe("vedi https://x.example/a");
    expect(email.text).toBe("(https://x.example/b)");
  });

  it("removes NUL characters from every string field", async () => {
    const encoded = (s: string) => `=?utf-8?B?${Buffer.from(s).toString("base64")}?=`;
    const email = await parseGmailMessage(
      "box\u00001",
      message(
        mime(
          `From: ${encoded("Mar\u0000co")} <=?utf-8?Q?mar=00co?=@example.com>`,
          `To: ${encoded("An\u0000na")} <anna@example.com>`,
          "Cc: =?utf-8?Q?lu=00ca?=@example.com",
          `Subject: ${encoded("Ci\u0000ao")}`,
          "",
          "bo\u0000dy",
        ),
        { id: "m\u00001", threadId: "t\u00001", labelIds: ["IN\u0000BOX"] },
      ),
    );
    expect(JSON.stringify(email)).not.toContain("\\u0000");
    expect(email).toMatchObject({
      from: { name: "Marco", email: "marco@example.com" },
      subject: "Ciao",
      to: [{ name: "Anna", email: "anna@example.com" }],
      cc: [{ email: "luca@example.com" }],
      text: "body",
    });
  });

  it.each([
    ["a MIME part header block over the parser limit", `Subject: segreto\r\nX-Pad: ${"a".repeat(2_000_000)}\r\n\r\nx`, {}],
    ["an invalid internalDate", "Subject: segreto\r\n\r\nx", { internalDate: "segreto" }],
  ])("reports a parse failure without content: %s", async (_name, source, over) => {
    const err: unknown = await parseGmailMessage("box1", message(source, over)).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ConnectorError);
    const failure = err as ConnectorError;
    expect(failure.code).toBe("parse_failed");
    expect(failure.message).toBe("parse_failed");
    expect(failure.cause).toBeUndefined();
    expect(String(failure)).not.toContain("segreto");
    expect(failure.stack).not.toContain("segreto");
  });
});
