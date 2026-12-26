import { createHash, randomUUID } from "node:crypto";
import { inspect } from "node:util";
import { ConnectorError } from "@eei/connectors";
import { markSanitized } from "@eei/core/internal";
import { createDb, createOrg, markNeedsReauth, withOrg } from "@eei/db";
import { skipDbTests } from "@eei/db/testing";
import { type Detector, rehydrate, type SanitizeResult, type Sanitizer } from "@eei/pii";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ingestMessage } from "./ingest.js";
import { SafeError } from "./safe-error.js";
import {
  BODY,
  createIngestFixture,
  gmailMessage,
  IBAN,
  type IngestFixture,
  MARCO,
  patterns,
  PHONE,
  sanitizerWith,
} from "./ingest.test-util.js";

const SECRET = `Marco Rossi ${PHONE}`;
const blind: Detector = { name: "blind", detect: async () => [] };
const broken: Detector = {
  name: "broken",
  detect: async () => {
    throw new Error(SECRET);
  },
};
const hanging: Detector = { name: "hanging", detect: () => new Promise(() => {}) };
const failing = (reason: Extract<SanitizeResult, { ok: false }>["reason"]): Sanitizer => ({
  sanitize: async () => ({ ok: false, reason, detail: "x" }),
});

describe.skipIf(skipDbTests)("ingestMessage", () => {
  let f: IngestFixture;

  const ingest = (messageId: string, isLast = false) =>
    ingestMessage(f.deps, { ...f.ref, messageId }, { isLast });
  /** Runs an ingest that must fail and checks that its error carries nothing but a code. */
  const failure = async (messageId: string, isLast = false) => {
    const error: unknown = await ingest(messageId, isLast).then(
      () => expect.fail("ingest did not fail"),
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(SafeError);
    expect(inspect(error, { showHidden: true, depth: null })).not.toMatch(/Marco|1234/);
    return (error as SafeError).code;
  };
  const review = (id: string, reason: string, threadId: string | null = "aa01") =>
    expect.objectContaining({
      provider_message_id: id,
      provider_thread_id: threadId,
      status: "needs_review",
      review_reason: reason,
      subject: null,
      text: null,
      content_hash: null,
    });

  beforeAll(async () => {
    f = await createIngestFixture();
  });
  afterAll(() => f?.drop());
  beforeEach(() => f.reset());

  it("stores sanitized text and no raw values anywhere", async () => {
    const message = gmailMessage("a1");
    await f.receive(message);
    expect(await ingest("a1")).toBe("stored");

    const [row] = await f.rows();
    expect(row).toMatchObject({ status: "sanitized", provider_thread_id: "aa01", review_reason: null });
    expect(row?.text).toContain("[PERSON_1]");
    expect(row?.text).toContain("[PHONE_1]");
    expect(row?.subject).toBe("Invoice from [PERSON_1]");
    expect(await f.pending()).toEqual([]);
    expect(f.clientFor).toHaveBeenCalledWith("first-token");

    const tables = await f.dumpAllTables();
    expect(Object.keys(tables)).toEqual(
      expect.arrayContaining(["orgs", "mailboxes", "messages", "pending_messages", "pii_vault", "audit_log"]),
    );
    // The vault does hold the values, so their absence below is due to encryption.
    expect((await f.tokens("aa01")).entries().map((e) => e.value)).toEqual(
      expect.arrayContaining([MARCO.name, MARCO.email, PHONE, IBAN]),
    );
    expect(tables.pii_vault).toHaveLength(1);
    const sealed = (tables.pii_vault as { sealed_tokens: string }[]).map((r) =>
      Buffer.from(r.sealed_tokens, "base64").toString("latin1"),
    );
    const dump = JSON.stringify(tables) + sealed.join();
    for (const value of [MARCO.name, "Marco", "Rossi", MARCO.email, PHONE, "1234 5678", IBAN, message.raw]) {
      expect(dump).not.toContain(value);
    }
  });

  it("keeps tokens consistent across parallel messages of one thread", async () => {
    // Slow enough that all five overlap unless the thread is locked.
    const slow: Detector = {
      name: "slow",
      detect: async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
        return [];
      },
    };
    f.deps.sanitizer = sanitizerWith(patterns, slow);
    const people = ["Anna Bianchi", "Luca Verdi", "Sara Conti", "Paolo Greco", "Elena Serra"];
    const bodies = people.map((name, i) => `${name} here, call +39 02 1234 567${i}.`);
    const messages = people.map((name, i) =>
      gmailMessage(`b${i}`, { from: { name, email: `person${i}@example.com` }, body: bodies[i]! }),
    );
    await f.receive(...messages);
    expect(await Promise.all(messages.map((m) => ingest(m.id)))).toEqual(people.map(() => "stored"));

    const tokens = await f.tokens("aa01");
    const entries = tokens.entries();
    expect(new Set(entries.map((e) => e.token)).size).toBe(entries.length);
    expect(entries.filter((e) => e.type === "PERSON").map((e) => e.value).sort()).toEqual([...people].sort());
    const rows = await f.rows();
    expect(rows.map((row) => rehydrate(row.text ?? "", tokens))).toEqual(bodies);
  });

  it.each(["SPAM", "TRASH", "DRAFT", "CHAT", "CATEGORY_PROMOTIONS"])("skips %s", async (label) => {
    await f.receive(gmailMessage("a1", { labels: ["INBOX", label] }));
    expect(await ingest("a1")).toBe("skipped");
    expect(await f.rows()).toEqual([]);
    expect(await f.pending()).toEqual([]);
  });

  it("keeps SENT", async () => {
    await f.receive(gmailMessage("a1", { labels: ["SENT"] }));
    expect(await ingest("a1")).toBe("stored");
  });

  it("skips a message deleted before fetch", async () => {
    await f.receive(gmailMessage("a1"));
    f.inbox.clear();
    expect(await ingest("a1")).toBe("skipped");
    expect(await f.rows()).toEqual([]);
    expect(await f.pending()).toEqual([]);
  });

  it("does not refetch a stored message", async () => {
    await f.receive(gmailMessage("a1"));
    await ingest("a1");
    const before = await f.rows();
    await f.forcePending("a1");
    f.clientFor.mockClear();
    f.getMessage.mockClear();

    expect(await ingest("a1")).toBe("skipped");
    expect(f.clientFor).not.toHaveBeenCalled();
    expect(f.getMessage).not.toHaveBeenCalled();
    expect(await f.rows()).toEqual(before);
    expect(await f.pending()).toEqual([]);
  });

  it.each([
    ["detector_failed", broken],
    ["detector_timeout", hanging],
  ])("retries %s, then stores needs_review", async (code, detector) => {
    f.deps.sanitizer = sanitizerWith(patterns, detector);
    await f.receive(gmailMessage("a1"));
    expect(await failure("a1")).toBe(code);
    expect(await f.rows()).toEqual([]);
    expect(await f.pending()).toEqual(["a1"]);

    expect(await ingest("a1", true)).toBe("needs_review");
    expect(await f.rows()).toEqual([review("a1", code)]);
    expect(await f.pending()).toEqual([]);
  });

  it("retries an unknown error, then stores needs_review as internal", async () => {
    f.deps.sanitizer = {
      sanitize: async () => {
        throw new Error(SECRET);
      },
    };
    await f.receive(gmailMessage("a1"));
    expect(await failure("a1")).toBe("internal");
    expect(await f.rows()).toEqual([]);
    expect(await f.pending()).toEqual(["a1"]);

    expect(await ingest("a1", true)).toBe("needs_review");
    expect(await f.rows()).toEqual([review("a1", "internal")]);
    expect(JSON.stringify(await f.dumpAllTables())).not.toMatch(/Marco|1234 5678/);
  });

  it("stores needs_review at once on tripwire and invalid_input", async () => {
    await f.receive(gmailMessage("a1"), gmailMessage("a2"));
    f.deps.sanitizer = sanitizerWith(blind);
    expect(await ingest("a1")).toBe("needs_review");
    f.deps.sanitizer = failing("invalid_input");
    expect(await ingest("a2")).toBe("needs_review");
    expect(await f.rows()).toEqual([review("a1", "tripwire"), review("a2", "invalid_input")]);
    expect(await f.pending()).toEqual([]);
  });

  it("stores needs_review at once when a message cannot be parsed", async () => {
    // Beyond the range of a date.
    await f.receive({ ...gmailMessage("a1"), internalDate: "99999999999999999999" });
    expect(await ingest("a1")).toBe("needs_review");
    expect(await f.rows()).toEqual([review("a1", "parse_failed")]);
    expect(await f.pending()).toEqual([]);
  });

  it("leaves the vault unchanged when sanitizing fails", async () => {
    await f.receive(gmailMessage("a1"));
    await ingest("a1");
    const vault = async () => (await f.dumpAllTables()).pii_vault;
    const before = await vault();

    const luca = { from: { name: "Luca Verdi", email: "luca@example.com" } };
    await f.receive(gmailMessage("a2", luca), gmailMessage("a3", luca));
    f.deps.sanitizer = sanitizerWith(blind);
    expect(await ingest("a2")).toBe("needs_review");
    f.deps.sanitizer = sanitizerWith(patterns, broken);
    expect(await failure("a3")).toBe("detector_failed");
    expect(await vault()).toEqual(before);
  });

  it("stores needs_review when the sanitized row cannot be inserted", async () => {
    const real = sanitizerWith(patterns);
    f.deps.sanitizer = {
      async sanitize(email, tokens) {
        const result = await real.sanitize(email, tokens);
        // Postgres cannot store NUL.
        return result.ok ? { ...result, email: { ...result.email, text: markSanitized("\0") } } : result;
      },
    };
    await f.receive(gmailMessage("a1"));
    const vault = async () => (await f.dumpAllTables()).pii_vault;
    const before = await vault();
    expect(await failure("a1")).toBe("db_error");
    expect(await f.rows()).toEqual([]);
    expect(await f.pending()).toEqual(["a1"]);

    expect(await ingest("a1", true)).toBe("needs_review");
    expect(await f.rows()).toEqual([review("a1", "internal")]);
    expect(await vault()).toEqual(before);
  });

  it.each(["fetch_failed", "rate_limited"] as const)("never gives up on %s", async (code) => {
    await f.receive(gmailMessage("a1"));
    f.getMessage.mockRejectedValue(new ConnectorError(code));
    expect(await failure("a1")).toBe(code);
    expect(await failure("a1", true)).toBe(code);
    expect(await f.rows()).toEqual([]);
    expect(await f.pending()).toEqual(["a1"]);
  });

  it.each([false, true])("marks the mailbox on auth_revoked and keeps the message pending (last: %s)", async (isLast) => {
    await f.receive(gmailMessage("a1"));
    f.getMessage.mockRejectedValue(new ConnectorError("auth_revoked"));
    expect(await failure("a1", isLast)).toBe("auth_revoked");
    expect((await f.mailbox())?.status).toBe("needs_reauth");
    expect(await f.rows()).toEqual([]);
    expect(await f.pending()).toEqual(["a1"]);
  });

  it("keeps the message pending when marking a revoked mailbox fails", async () => {
    await f.receive(gmailMessage("a1"));
    const unreachable = createDb("postgres://127.0.0.1:1/none");
    f.getMessage.mockImplementationOnce(async () => {
      f.deps.db = unreachable;
      throw new ConnectorError("auth_revoked");
    });
    expect(await failure("a1", true)).toBe("auth_revoked");
    await unreachable.close();
    expect(await f.rows()).toEqual([]);
    expect(await f.pending()).toEqual(["a1"]);
  });

  it("keeps a new connection active when the old token is refused", async () => {
    await f.receive(gmailMessage("a1"));
    f.getMessage.mockImplementationOnce(async () => {
      await f.connect("second-token");
      throw new ConnectorError("auth_revoked");
    });
    expect(await failure("a1")).toBe("auth_revoked");
    expect((await f.mailbox())?.status).toBe("active");
    expect(await ingest("a1")).toBe("stored");
    expect(f.clientFor).toHaveBeenLastCalledWith("second-token");
  });

  it("does not call Gmail for a mailbox that needs reauth", async () => {
    await f.receive(gmailMessage("a1"));
    await withOrg(f.db, f.ref.orgId, (tx) => markNeedsReauth(tx, f.ref.mailboxId, 1));
    expect(await ingest("a1", true)).toBe("skipped");
    expect(f.clientFor).not.toHaveBeenCalled();
    expect(await f.rows()).toEqual([]);
    expect(await f.pending()).toEqual(["a1"]);
  });

  it("skips a mailbox that does not exist", async () => {
    const job = { ...f.ref, mailboxId: randomUUID(), messageId: "a1" };
    expect(await ingestMessage(f.deps, job, { isLast: true })).toBe("skipped");
    expect(f.clientFor).not.toHaveBeenCalled();
  });

  it("hashes content with the org's key", async () => {
    const hashes = async () => (await f.rows()).map((row) => row.content_hash);
    await f.receive(gmailMessage("a1"), gmailMessage("a2"), gmailMessage("a3", { body: "Other text" }));
    for (const id of ["a1", "a2", "a3"]) await ingest(id);
    const [first, same, other] = await hashes();
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(same).toBe(first);
    expect(other).not.toBe(first);

    const subject = "Invoice from Marco Rossi";
    for (const plain of [subject + BODY, `${subject}\0${BODY}`, `${subject}\n\n${BODY}`]) {
      expect(first).not.toBe(createHash("sha256").update(plain).digest("hex"));
    }

    f.ref.orgId = (await createOrg(f.db, "Other", f.masterKey)).orgId;
    f.ref.mailboxId = (await f.connect("token")).mailboxId;
    await f.receive(gmailMessage("a1"));
    await ingest("a1");
    expect(await hashes()).not.toEqual([first]);
  });
});
