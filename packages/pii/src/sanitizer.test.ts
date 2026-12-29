import { describe, expect, it } from "vitest";
import type { Detection, RawEmail } from "@eei/core";
import type { Detector } from "./detector.js";
import { createPatternDetector } from "./detectors/patterns.js";
import { createSanitizer, type SanitizerOptions } from "./sanitizer.js";
import { ThreadTokens } from "./tokens.js";

const OPTS: SanitizerOptions = {
  level: "standard",
  detectorTimeoutMs: 1000,
  defaultPhoneCountry: "IT",
  orgDomains: ["acme.com"],
  allowlist: [],
};

function email(over: Partial<RawEmail> = {}): RawEmail {
  return {
    mailboxId: "mb-1",
    messageId: "m-1",
    threadId: "t-1",
    from: { email: "noreply@example.org" },
    to: [],
    cc: [],
    subject: "Hello",
    text: "",
    receivedAt: "2026-12-25T10:00:00Z",
    labels: [],
    ...over,
  };
}

const combinedOf = (e: RawEmail) => `${e.subject}\n\n${e.text}`;

/** A detector that reports every occurrence of each quote with the given type. */
function quoteDetector(name: string, items: [quote: string, type: Detection["type"]][]): Detector {
  return {
    name,
    detect(text) {
      const out: Detection[] = [];
      for (const [quote, type] of items) {
        for (let i = text.indexOf(quote); i >= 0; i = text.indexOf(quote, i + 1)) {
          out.push({ start: i, end: i + quote.length, type, source: name === "llm" ? "llm" : "ner", score: 0.9 });
        }
      }
      return Promise.resolve(out);
    },
  };
}

/** Finds nothing; isolates header matching and the tripwire. */
const none: Detector = { name: "none", detect: () => Promise.resolve([]) };

const pattern = () => createPatternDetector({ defaultPhoneCountry: "IT" });

function allText(r: Awaited<ReturnType<ReturnType<typeof createSanitizer>["sanitize"]>>): string {
  if (!r.ok) throw new Error(`expected ok, got ${r.reason}`);
  const e = r.email;
  return [e.subject, e.text, e.from.display, ...e.to.map((a) => a.display), ...e.cc.map((a) => a.display)].join("\n");
}

describe("sanitizer", () => {
  it("removes a quoted reply's name, address and phone", async () => {
    const e = email({
      from: { name: "Marco Rossi", email: "marco@x.it" },
      text: "Thanks!\n\nOn Mon, Marco Rossi <marco@x.it> wrote:\n> call me at +39 347 123 4567",
    });
    const r = await createSanitizer([pattern()], OPTS).sanitize(e, new ThreadTokens());
    const out = allText(r);
    for (const leak of ["Marco", "Rossi", "marco@x.it", "347"]) expect(out).not.toContain(leak);
    expect(out).toContain("[PERSON_1]");
    expect(out).toContain("[EMAIL_1]");
    expect(r.ok && r.email.from.display).toBe("[PERSON_1] <[EMAIL_1]>");
  });

  it("replaces a signature's name and phone", async () => {
    const e = email({ text: "See you then.\n--\nGiulia Bianchi\nTel. 02 1234 5678" });
    const ner = quoteDetector("ner", [["Giulia Bianchi", "PERSON"]]);
    const r = await createSanitizer([pattern(), ner], OPTS).sanitize(e, new ThreadTokens());
    const out = allText(r);
    expect(out).not.toContain("Giulia");
    expect(out).not.toContain("Bianchi");
    expect(out).not.toContain("1234");
    expect(r.ok && r.email.text).toBe("See you then.\n--\n[PERSON_1]\nTel. [PHONE_1]");
  });

  it("returns detector_timeout and no email when a detector never resolves", async () => {
    const hang: Detector = { name: "hang", detect: () => new Promise<Detection[]>(() => {}) };
    const r = await createSanitizer([pattern(), hang], { ...OPTS, detectorTimeoutMs: 50 }).sanitize(
      email({ text: "hi" }),
      new ThreadTokens(),
    );
    expect(r).toEqual({ ok: false, reason: "detector_timeout", detail: "hang" });
    expect(r).not.toHaveProperty("email");
  });

  it("gives a detector its time limit once per 6,000-character chunk", async () => {
    const steady: Detector = {
      name: "steady",
      detect: async () => {
        await new Promise((resolve) => setTimeout(resolve, 250));
        return [];
      },
    };
    const s = createSanitizer([steady], { ...OPTS, detectorTimeoutMs: 100 });
    const run = (length: number) => s.sanitize(email({ text: "word ".repeat(length / 5) }), new ThreadTokens());
    expect(await run(5_000)).toMatchObject({ ok: false, reason: "detector_timeout" });
    expect(await run(20_000)).toMatchObject({ ok: true });
  });

  it("does not turn a very long time limit into none", async () => {
    const steady: Detector = { name: "steady", detect: () => new Promise((r) => setTimeout(() => r([]), 50)) };
    const s = createSanitizer([steady], { ...OPTS, detectorTimeoutMs: 2 ** 31 - 1 });
    expect(await s.sanitize(email({ text: "word ".repeat(4_000) }), new ThreadTokens())).toMatchObject({ ok: true });
  });

  it("aborts a timed-out detector and ignores its late result", async () => {
    let signal: AbortSignal | undefined;
    let settled = false;
    const late: Detector = {
      name: "late",
      detect(text, s) {
        signal = s;
        return new Promise((resolve) =>
          setTimeout(() => {
            settled = true;
            resolve([{ start: 0, end: text.length, type: "PERSON", source: "ner", score: 1 }]);
          }, 80),
        );
      },
    };
    const tokens = new ThreadTokens();
    tokens.tokenFor("PERSON", "Existing Person");
    const before = tokens.entries();
    const r = await createSanitizer([late], { ...OPTS, detectorTimeoutMs: 20 }).sanitize(
      email({ from: { name: "Marco Rossi", email: "marco@x.it" }, text: "hello" }),
      tokens,
    );
    expect(r).toMatchObject({ ok: false, reason: "detector_timeout" });
    expect(signal?.aborted).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(settled).toBe(true);
    expect(tokens.entries()).toEqual(before);
  });

  it("returns detector_failed with only the detector name, never the error text", async () => {
    const body = "secret body for mario.verdi@example.it";
    const boom: Detector = {
      name: "boom",
      detect: (text) => Promise.reject(new Error(`model failed on input: ${text}`)),
    };
    const r = await createSanitizer([pattern(), boom], OPTS).sanitize(email({ text: body }), new ThreadTokens());
    expect(r).toEqual({ ok: false, reason: "detector_failed", detail: "boom" });
    expect(r).not.toHaveProperty("email");
    if (!r.ok) {
      expect(r.detail).not.toContain("secret");
      expect(r.detail).not.toContain("mario.verdi");
    }
  });

  it("treats a synchronous throw as detector_failed", async () => {
    const sync: Detector = {
      name: "sync",
      detect: () => {
        throw new Error("boom");
      },
    };
    const r = await createSanitizer([sync], OPTS).sanitize(email({ text: "x" }), new ThreadTokens());
    expect(r).toEqual({ ok: false, reason: "detector_failed", detail: "sync" });
  });

  it("treats an out-of-range detection as detector_failed", async () => {
    const bad: Detector = {
      name: "bad",
      detect: (text) => Promise.resolve([{ start: 0, end: text.length + 5, type: "PERSON", source: "ner", score: 1 }]),
    };
    const r = await createSanitizer([bad], OPTS).sanitize(email({ text: "x" }), new ThreadTokens());
    expect(r).toEqual({ ok: false, reason: "detector_failed", detail: "bad" });
  });

  it("refuses to build without detectors or with a malformed entry", () => {
    expect(() => createSanitizer([], OPTS)).toThrow();
    for (const bad of [null, undefined, {}, { name: "x" }, { name: 1, detect: () => Promise.resolve([]) }]) {
      expect(() => createSanitizer([pattern(), bad as unknown as Detector], OPTS)).toThrow();
    }
  });

  it("returns invalid_input with only a field path for a malformed email", async () => {
    const s = createSanitizer([pattern()], OPTS);
    const bad = { ...email({ text: "secret mario.verdi@example.it" }), receivedAt: "yesterday" };
    const r = await s.sanitize(bad, new ThreadTokens());
    expect(r).toEqual({ ok: false, reason: "invalid_input", detail: "receivedAt" });
    const noText = { ...email(), text: undefined } as unknown as RawEmail;
    expect(await s.sanitize(noText, new ThreadTokens())).toMatchObject({ ok: false, reason: "invalid_input" });
  });

  it("fails closed when any one of several detectors fails, wherever it sits", async () => {
    const boom: Detector = { name: "boom", detect: () => Promise.reject(new Error("x")) };
    for (const list of [[boom, pattern()], [pattern(), boom], [pattern(), pattern(), boom]]) {
      const r = await createSanitizer(list, OPTS).sanitize(email({ text: "Mario" }), new ThreadTokens());
      expect(r).toEqual({ ok: false, reason: "detector_failed", detail: "boom" });
    }
  });

  it("fires the tripwire on a leftover email and leaves tokens unchanged", async () => {
    const tokens = new ThreadTokens();
    tokens.tokenFor("PERSON", "Existing Person");
    const before = tokens.entries();
    const e = email({ from: { name: "Marco Rossi", email: "marco@x.it" }, text: "write to a@b.it, Marco Rossi" });
    const r = await createSanitizer([none], OPTS).sanitize(e, tokens);
    expect(r).toEqual({ ok: false, reason: "tripwire", detail: "EMAIL" });
    expect(r).not.toHaveProperty("email");
    expect(tokens.entries()).toEqual(before);
  });

  it("does not let bracketed original text hide a leak from the tripwire", async () => {
    const r = await createSanitizer([none], OPTS).sanitize(email({ text: "see [a@b.it]" }), new ThreadTokens());
    expect(r).toEqual({ ok: false, reason: "tripwire", detail: "EMAIL" });
  });

  it("commits new tokens to the caller on success, continuing its numbering", async () => {
    const tokens = new ThreadTokens();
    tokens.tokenFor("PERSON", "Existing Person");
    const e = email({ from: { name: "Marco Rossi", email: "marco@x.it" }, text: "Ciao Marco Rossi" });
    const r = await createSanitizer([none], OPTS).sanitize(e, tokens);
    expect(r.ok && r.email.from.display).toBe("[PERSON_2] <[EMAIL_1]>");
    expect(r.ok && r.email.text).toBe("Ciao [PERSON_2]");
    expect(tokens.entries().map((x) => x.token)).toEqual(["[PERSON_1]", "[PERSON_2]", "[EMAIL_1]"]);
  });

  it("keeps allowlisted terms", async () => {
    const ner = quoteDetector("ner", [["Acme", "PERSON"]]);
    const r = await createSanitizer([ner], { ...OPTS, allowlist: ["Acme"] }).sanitize(
      email({ text: "Welcome to ACME and Acme." }),
      new ThreadTokens(),
    );
    expect(r.ok && r.email.text).toBe("Welcome to ACME and Acme.");
  });

  it("marks org-domain addresses internal with a lower-cased domain", async () => {
    const e = email({ from: { email: "x@ACME.com" }, to: [{ name: "Bob Smith", email: "bob@other.io" }] });
    const r = await createSanitizer([none], OPTS).sanitize(e, new ThreadTokens());
    if (!r.ok) throw new Error(r.reason);
    expect(r.email.from).toEqual({ display: "[EMAIL_1]", domain: "acme.com", internal: true });
    expect(r.email.to).toEqual([{ display: "[PERSON_1] <[EMAIL_2]>", domain: "other.io", internal: false }]);
  });

  it.each([
    ["x@Mail.Example.co.uk", "mail.example.co.uk"],
    ["x@xn--mller-kva.example", "xn--mller-kva.example"],
    ["x@müller.example", "müller.example"],
    ["mario@[192.168.1.5]", ""],
    ["mario@192.168.1.5", ""],
    ["mario@rossi.example tel 3331234567", ""],
    ["mario@Mario Rossi", ""],
    ["mario@rossi", ""],
    ["mario%40rossi.example", ""],
    ["a@mario%40rossi.example", ""],
    ["a@-x.example", ""],
    ["a@x..example", ""],
    [`a@${"x.".repeat(130)}example`, ""],
  ])("keeps the domain of %s only if it is a hostname", async (address, domain) => {
    const r = await createSanitizer([none], OPTS).sanitize(email({ from: { email: address } }), new ThreadTokens());
    expect(r.ok && r.email.from).toEqual({ display: "[EMAIL_1]", domain, internal: false });
  });

  it("generalizes age and city", async () => {
    const llm = quoteDetector("llm", [["living in Rome", "LOCATION"]]);
    const r = await createSanitizer([pattern(), llm], OPTS).sanitize(
      email({ text: "I'm 47 years old living in Rome" }),
      new ThreadTokens(),
    );
    if (!r.ok) throw new Error(r.reason);
    expect(r.email.text).not.toContain("47");
    expect(r.email.text).not.toContain("Rome");
    expect(r.email.text).toContain("[AGE: 40-49]");
    expect(r.email.text).toContain("[CITY in Italy]");
  });

  it("matches header names on word boundaries and skips short names", async () => {
    const e = email({
      from: { name: "Ann Lee", email: "ann@x.io" },
      to: [{ name: "Al", email: "al@y.io" }],
      text: "Annual report from ann, Al and ANN@X.IO",
    });
    const r = await createSanitizer([none], OPTS).sanitize(e, new ThreadTokens());
    if (!r.ok) throw new Error(r.reason);
    expect(r.email.text).toBe("Annual report from [PERSON_3], Al and [EMAIL_1]");
  });

  it("matches a participant's address in percent-encoded form", async () => {
    const e = email({
      from: { email: "o'brien+news@x.example" },
      text: "a O%27Brien%2Bnews%40x.example b o'brien%2bnews%2540x%2Eexample c o'brien+news@x.example",
    });
    const r = await createSanitizer([none], OPTS).sanitize(e, new ThreadTokens());
    expect(r.ok && r.email.text).toMatch(/^a \[EMAIL_\d\] b \[EMAIL_\d\] c \[EMAIL_1\]$/);
  });

  it("fires the tripwire on an encoded address no detector reported", async () => {
    const base64 = Buffer.from("marco.rossi@example.it").toString("base64url");
    for (const [text, detail] of [["a marco%40x.example", "EMAIL"], [`https://x.example/u/${base64}`, "EMAIL"]] as const) {
      const r = await createSanitizer([none], OPTS).sanitize(email({ text }), new ThreadTokens());
      expect(r).toEqual({ ok: false, reason: "tripwire", detail });
    }
  });

  it("matches a header name across a line break", async () => {
    const e = email({ from: { name: "Marco Rossi", email: "m@x.it" }, text: "Best,\nMarco\nRossi" });
    const r = await createSanitizer([none], OPTS).sanitize(e, new ThreadTokens());
    expect(r.ok && r.email.text).toBe("Best,\n[PERSON_1]");
  });

  it("splits subject and text at the separator even when the subject has blank lines", async () => {
    const e = email({ from: { name: "Marco Rossi", email: "m@x.it" }, subject: "Re:\n\nMarco Rossi", text: "Body\n\nmore" });
    const r = await createSanitizer([none], OPTS).sanitize(e, new ThreadTokens());
    if (!r.ok) throw new Error(r.reason);
    expect(r.email.subject).toBe("Re:\n\n[PERSON_1]");
    expect(r.email.text).toBe("Body\n\nmore");
  });

  it("replaces both halves of a detection that spans subject and body", async () => {
    const e = email({ subject: "Lunch with Giulia", text: "Bianchi today" });
    const spanning: Detector = {
      name: "ner",
      detect: (text) => {
        const start = text.indexOf("Giulia");
        return Promise.resolve([{ start, end: text.indexOf("Bianchi") + 7, type: "PERSON", source: "ner", score: 1 }]);
      },
    };
    expect(combinedOf(e)).toContain("Giulia\n\nBianchi");
    const r = await createSanitizer([spanning], OPTS).sanitize(e, new ThreadTokens());
    if (!r.ok) throw new Error(r.reason);
    expect(r.email.subject).toBe("Lunch with [PERSON_1]");
    expect(r.email.text).toBe("[PERSON_2] today");
  });

  it("passes the combined text to detectors and returns merged detections", async () => {
    let seen = "";
    const spy: Detector = {
      name: "spy",
      detect: (text) => {
        seen = text;
        return Promise.resolve([]);
      },
    };
    const e = email({ subject: "S", text: "write to bob@y.io" });
    const r = await createSanitizer([spy, pattern()], OPTS).sanitize(e, new ThreadTokens());
    expect(seen).toBe(combinedOf(e));
    expect(r.ok && r.detections.map((d) => d.type)).toEqual(["EMAIL"]);
  });

  it("rejects an unsupported phone country at creation", () => {
    expect(() => createSanitizer([none], { ...OPTS, defaultPhoneCountry: "XX" })).toThrow();
  });
});
