import { ConnectorError, type GmailClient } from "@eei/connectors";
import { withOrg, listUnacted } from "@eei/db";
import { skipDbTests } from "@eei/db/testing";
import { fakeModel } from "@eei/llm/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type ActDeps, actOnMessage } from "./act.js";
import { analyzeMessage } from "./analyze.js";
import { ingestMessage } from "./ingest.js";
import { createIngestFixture, gmailMessage, IBAN, type IngestFixture, MARCO } from "./ingest.test-util.js";

const NOW = new Date("2026-01-02T12:00:00Z");
const INSIGHT = {
  category: "billing", priority: 1, summary: "x", actionItems: [], deadlines: [], needsReply: true, confidence: 1,
};

describe.skipIf(skipDbTests)("actOnMessage", () => {
  let f: IngestFixture;
  let deps: ActDeps;
  const reply = vi.fn<(prompt: string) => unknown>();
  const gmail = {
    ensureLabels: vi.fn<GmailClient["ensureLabels"]>(),
    addLabels: vi.fn<GmailClient["addLabels"]>(),
    getReplyHeaders: vi.fn<GmailClient["getReplyHeaders"]>(),
    createDraft: vi.fn<GmailClient["createDraft"]>(),
  };
  const job = (messageId: string) => ({ ...f.ref, messageId });
  const act = (id = "a1") => actOnMessage(deps, job(id));
  const store = async (id: string, o: Parameters<typeof gmailMessage>[1] = {}) => {
    await f.receive(gmailMessage(id, o));
    await ingestMessage(f.deps, job(id), { isLast: true });
    await analyzeMessage({ ...deps, model: fakeModel(() => INSIGHT) }, job(id));
  };
  const open = () => withOrg(f.db, f.ref.orgId, (tx) => listUnacted(tx, f.ref.mailboxId, 10));
  const draftText = () => {
    const [head = "", body = ""] = Buffer.from(gmail.createDraft.mock.calls[0]![1], "base64url").toString().split("\r\n\r\n");
    return { head, body: Buffer.from(body, "base64").toString() };
  };

  beforeAll(async () => {
    f = await createIngestFixture();
  });
  afterAll(() => f?.drop());
  beforeEach(async () => {
    await f.reset();
    await f.connect("second-token", true);
    f.clientFor.mockReturnValue({ getMessage: f.getMessage, ...gmail } as Partial<GmailClient> as GmailClient);
    gmail.ensureLabels.mockImplementation(async (names) => [...names]);
    gmail.addLabels.mockResolvedValue();
    gmail.getReplyHeaders.mockResolvedValue({
      from: `${MARCO.name} <${MARCO.email}>`, subject: "Invoice", messageId: "<1@x>", isAutomatic: false,
    });
    gmail.createDraft.mockResolvedValue({ draftId: "d1" });
    reply.mockReturnValue({ body: "Dear [PERSON_1], paying [IBAN_1]. Call +39 02 9999 8888." });
    deps = {
      db: f.db, masterKey: f.masterKey, clientFor: f.clientFor, prices: {}, timeoutMs: 5000,
      defaultPhoneCountry: "IT", draftModel: fakeModel(reply), now: () => NOW,
    };
    await store("a1");
  });

  it("labels and drafts once, with the real name but without bank details", async () => {
    expect(await open()).toEqual(["a1"]);
    expect(await act()).toBe("drafted");
    expect(await act()).toBe("skipped");
    expect(await open()).toEqual([]);
    expect(gmail.addLabels.mock.calls).toEqual([["a1", ["EEI/Billing", "EEI/Today", "EEI/Needs reply"]]]);
    expect(gmail.createDraft).toHaveBeenCalledTimes(1);
    const { head, body } = draftText();
    expect(head).toContain(`To: ${MARCO.name} <${MARCO.email}>\r\nSubject: Re: Invoice\r\nIn-Reply-To: <1@x>`);
    expect(body).toBe("Dear Marco Rossi, paying [IBAN_1]. Call [removed].");
    expect(JSON.stringify(await f.dumpAllTables())).not.toContain("Dear");
    expect(body).not.toContain(IBAN);
  });

  it("does nothing in a mailbox that may only be read", async () => {
    await f.connect("third-token", false);
    expect(await act()).toBe("skipped");
    expect(gmail.addLabels).not.toHaveBeenCalled();
    expect(await open()).toEqual(["a1"]);
  });

  it("does not draft for automatic mail, old mail or mail already answered", async () => {
    gmail.getReplyHeaders.mockResolvedValueOnce({ from: "a@b.example", isAutomatic: true });
    expect(await act()).toBe("done");

    await store("old", { at: new Date("2025-12-01T00:00:00Z"), threadId: "t2" });
    expect(await act("old")).toBe("done");

    await store("asked", { threadId: "t3" });
    await store("sent", { threadId: "t3", labels: ["SENT"], at: NOW });
    expect(await act("asked")).toBe("done");
    expect(gmail.createDraft).not.toHaveBeenCalled();
  });

  it("never risks a second draft when Gmail's answer was lost", async () => {
    gmail.createDraft.mockRejectedValueOnce(new ConnectorError("fetch_failed"));
    await expect(act()).rejects.toMatchObject({ code: "fetch_failed" });
    expect(await act()).toBe("done");
    expect(gmail.createDraft).toHaveBeenCalledTimes(1);
  });

  it("asks again when Gmail refused for now", async () => {
    gmail.createDraft.mockRejectedValueOnce(new ConnectorError("rate_limited"));
    await expect(act()).rejects.toMatchObject({ code: "rate_limited" });
    expect(await act()).toBe("drafted");
  });

  it("still finishes when the model gives no usable reply, and when the message is gone", async () => {
    reply.mockReturnValue({ nonsense: 1 });
    expect(await act()).toBe("done");
    await store("gone");
    gmail.addLabels.mockRejectedValueOnce(new ConnectorError("not_found"));
    expect(await act("gone")).toBe("skipped");
    expect(await open()).toEqual([]);
  });

  it("marks the mailbox when the consent was taken back", async () => {
    gmail.ensureLabels.mockRejectedValueOnce(new ConnectorError("auth_revoked"));
    await expect(act()).rejects.toMatchObject({ code: "auth_revoked" });
    expect((await f.mailbox())?.status).toBe("needs_reauth");
  });
});
