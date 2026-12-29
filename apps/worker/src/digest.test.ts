import { type GmailClient, isOwnDigest, parseGmailMessage } from "@eei/connectors";
import { getDataKey, withOrg } from "@eei/db";
import { skipDbTests } from "@eei/db/testing";
import { fakeModel } from "@eei/llm/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { analyzeMessage } from "./analyze.js";
import { type DigestDeps, localTime, runDigest } from "./digest.js";
import { ingestMessage } from "./ingest.js";
import { createIngestFixture, gmailMessage, type IngestFixture, patterns, sanitizerWith } from "./ingest.test-util.js";

it("localTime follows the time zone and daylight saving", () => {
  expect(localTime(new Date("2026-07-01T22:30:00Z"), "Europe/Rome")).toEqual({ day: "2026-07-02", time: "00:30" });
  expect(localTime(new Date("2026-01-01T06:30:00Z"), "Europe/Rome")).toEqual({ day: "2026-01-01", time: "07:30" });
});

describe.skipIf(skipDbTests)("runDigest", () => {
  let f: IngestFixture;
  let deps: DigestDeps;
  let now: Date;
  const insertMessage = vi.fn<GmailClient["insertMessage"]>();
  const overview = vi.fn<(prompt: string) => unknown>();
  let model: ReturnType<typeof fakeModel>;

  const job = (messageId: string) => ({ ...f.ref, messageId });
  const store = async (id: string, person: string, priority: number) => {
    await f.receive(gmailMessage(id, { at: new Date(), threadId: `t-${id}`, from: { name: person, email: `${id}@b.example` } }));
    await ingestMessage(f.deps, job(id), { isLast: true });
    const insight = {
      category: "billing", priority, summary: "[PERSON_1] sent an invoice.", actionItems: [], deadlines: [], needsReply: priority === 1, confidence: 1,
    };
    await analyzeMessage({ ...deps, model: fakeModel(() => insight) }, job(id));
  };
  const parse = async () =>
    parseGmailMessage("box", { id: "1", threadId: "1", labelIds: [], internalDate: "0", raw: insertMessage.mock.calls[0]![0] });

  beforeAll(async () => {
    f = await createIngestFixture();
  });
  afterAll(() => f?.drop());
  beforeEach(async () => {
    await f.reset();
    await f.connect("second-token", true);
    f.deps.sanitizer = sanitizerWith(patterns);
    f.clientFor.mockReturnValue({ getMessage: f.getMessage, insertMessage } as Partial<GmailClient> as GmailClient);
    insertMessage.mockResolvedValue({ messageId: "m1" });
    overview.mockReturnValue({ overview: "Start with [PERSON_1]." });
    model = fakeModel(overview);
    now = new Date();
    deps = {
      db: f.db, masterKey: f.masterKey, clientFor: f.clientFor, prices: {}, timeoutMs: 5000,
      defaultPhoneCountry: "IT", deliver: true, model, now: () => now,
    };
  });

  it("lists people of different threads by name, most urgent first, and delivers once", async () => {
    await store("a1", "Marco Rossi", 3);
    await store("a2", "Giulia Verdi", 1);
    now = new Date(Date.now() + 1000);
    await setTime("00:00");
    expect(await runDigest(deps, f.ref)).toBe("delivered");
    expect(await runDigest(deps, f.ref)).toBe("not_due");
    expect(insertMessage).toHaveBeenCalledTimes(1);
    const mail = await parse();
    expect(mail.text).toBe(
      "Start with Giulia Verdi.\n\nToday\n- Giulia Verdi sent an invoice. (needs a reply)\n\nCan wait\n- Marco Rossi sent an invoice.",
    );
    expect(model.prompts[0]).not.toMatch(/Giulia|Marco/);
    expect(JSON.stringify(await f.query("select * from digests"))).not.toMatch(/Giulia|Marco/);
    const key = await withOrg(f.db, f.ref.orgId, (tx) => getDataKey(tx, f.masterKey));
    expect(isOwnDigest(insertMessage.mock.calls[0]![0], key, f.ref.mailboxId)).toBe(true);
  });

  it("is skipped by ingest when Gmail reports it as new mail", async () => {
    await store("a1", "Marco Rossi", 1);
    now = new Date(Date.now() + 1000);
    await setTime("00:00");
    await runDigest(deps, f.ref);
    await f.receive({ ...gmailMessage("m1"), raw: insertMessage.mock.calls[0]![0] });
    expect(await ingestMessage(f.deps, job("m1"), { isLast: true })).toBe("skipped");
    expect((await f.rows()).map((row) => row.provider_message_id)).toEqual(["a1"]);
  });

  it("still sends the list when the model fails, and retries a failed delivery", async () => {
    await store("a1", "Marco Rossi", 1);
    now = new Date(Date.now() + 1000);
    await setTime("00:00");
    overview.mockReturnValue({ nonsense: 1 });
    insertMessage.mockRejectedValueOnce(new Error("Marco Rossi"));
    await expect(runDigest(deps, f.ref)).rejects.toMatchObject({ message: "internal" });
    expect(await runDigest(deps, f.ref)).toBe("delivered");
    expect((await parse()).text).toMatch(/^Today\n- Marco Rossi/);
  });

  it("waits for its time, and can be turned off", async () => {
    now = new Date("2026-03-10T06:29:00Z");
    expect(await runDigest(deps, f.ref)).toBe("not_due");
    now = new Date("2026-03-10T06:30:00Z");
    expect(await runDigest(deps, f.ref)).toBe("empty");
    expect(await runDigest(deps, f.ref)).toBe("not_due");
    expect(insertMessage).not.toHaveBeenCalled();
  });

  it("writes but does not deliver when only reading is allowed", async () => {
    await store("a1", "Marco Rossi", 1);
    now = new Date(Date.now() + 1000);
    await setTime("00:00");
    deps.deliver = false;
    expect(await runDigest(deps, f.ref)).toBe("written");
    expect(insertMessage).not.toHaveBeenCalled();
  });

  const setTime = (digestTime: string) => f.setMailboxSettings({ digestTime });
});
