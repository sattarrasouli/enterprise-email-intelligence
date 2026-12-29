import { ConnectorError, type GmailClient } from "@eei/connectors";
import { type MailboxRef, markNeedsReauth, withOrg } from "@eei/db";
import { skipDbTests } from "@eei/db/testing";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createIngestFixture, type IngestFixture, OWNER } from "./ingest.test-util.js";
import { createLogger } from "./log.js";
import { FakeSubscription } from "./main.test-util.js";
import { createWatches, startPush } from "./push.js";

const REF: MailboxRef = {
  orgId: "0b8f6f0e-6d0c-4b52-8a53-0d1f3b0c7a11",
  mailboxId: "5a1c2b9e-93f4-4c0e-9d2a-7e6f1a2b3c4d",
};
const HOUR = 3_600_000;
const TOPIC = "projects/invented/topics/gmail";

let logs: string[];
const logger = createLogger({ write: (line) => void logs.push(line) });
const entries = () => logs.map((line) => JSON.parse(line) as Record<string, unknown>);

beforeEach(() => {
  logs = [];
});
afterEach(() => {
  expect(logs.join("")).not.toMatch(/acme\.example|@|invented/);
});

describe("startPush", () => {
  const mailboxIdFor = vi.fn<(email: string) => Promise<MailboxRef | null>>();
  const enqueueSync = vi.fn<(ref: MailboxRef) => Promise<void>>();
  let subscription: FakeSubscription;
  let push: { stop(): Promise<void> };

  beforeEach(() => {
    vi.resetAllMocks();
    mailboxIdFor.mockResolvedValue(REF);
    enqueueSync.mockResolvedValue();
    subscription = new FakeSubscription();
    push = startPush({ subscription, mailboxIdFor, enqueueSync, logger });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("queues a sync for a known mailbox, then acks", async () => {
    let queued = () => {};
    enqueueSync.mockImplementation(() => new Promise((resolve) => (queued = resolve)));
    const message = subscription.notify(OWNER);
    await vi.waitFor(() => expect(enqueueSync).toHaveBeenCalledExactlyOnceWith(REF));
    expect(mailboxIdFor).toHaveBeenCalledExactlyOnceWith(OWNER);
    expect(message.ack).not.toHaveBeenCalled();
    queued();
    await vi.waitFor(() => expect(message.ack).toHaveBeenCalledTimes(1));
    expect(message.nack).not.toHaveBeenCalled();
  });

  it("acks and ignores malformed payloads and unknown mailboxes", async () => {
    const malformed = subscription.deliver(`not json, ${OWNER}`);
    await vi.waitFor(() => expect(malformed.ack).toHaveBeenCalledTimes(1));
    expect(mailboxIdFor).not.toHaveBeenCalled();

    mailboxIdFor.mockResolvedValue(null);
    const unknown = subscription.notify("someone.else@acme.example");
    await vi.waitFor(() => expect(unknown.ack).toHaveBeenCalledTimes(1));

    expect(enqueueSync).not.toHaveBeenCalled();
    expect(malformed.nack).not.toHaveBeenCalled();
    expect(unknown.nack).not.toHaveBeenCalled();
    expect(entries()).toEqual([
      { level: 40, time: expect.any(Number), job: "push", outcome: "ignored", code: "malformed" },
      { level: 40, time: expect.any(Number), job: "push", outcome: "ignored", code: "unknown_mailbox" },
    ]);
  });

  it("nacks when the queue is unavailable", async () => {
    enqueueSync.mockRejectedValue(new Error(`redis://${OWNER}`));
    const message = subscription.notify(OWNER);
    await vi.waitFor(() => expect(message.nack).toHaveBeenCalledTimes(1));
    expect(message.ack).not.toHaveBeenCalled();
    expect(entries()).toEqual([
      { level: 40, time: expect.any(Number), job: "push", outcome: "failed", code: "internal" },
    ]);
  });

  it("nacks when the mailbox cannot be looked up", async () => {
    mailboxIdFor.mockRejectedValue(new Error(OWNER));
    const message = subscription.notify(OWNER);
    await vi.waitFor(() => expect(message.nack).toHaveBeenCalledTimes(1));
    expect(message.ack).not.toHaveBeenCalled();
  });

  it("nacks when Redis does not answer, instead of waiting without limit", async () => {
    vi.useFakeTimers();
    enqueueSync.mockReturnValue(new Promise(() => {}));
    const message = subscription.notify(OWNER);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(message.nack).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(message.nack).toHaveBeenCalledTimes(1);
    expect(message.ack).not.toHaveBeenCalled();
  });

  it("logs a code when the subscription fails or closes, and carries on", async () => {
    subscription.emit("error", Object.assign(new Error(`${OWNER} may not subscribe`), { code: 7 }));
    subscription.emit("close");
    expect(entries()).toEqual([
      { level: 50, time: expect.any(Number), job: "push", outcome: "subscription_error", code: "permission_denied" },
      { level: 50, time: expect.any(Number), job: "push", outcome: "subscription_closed" },
    ]);
    const message = subscription.notify(OWNER);
    await vi.waitFor(() => expect(message.ack).toHaveBeenCalledTimes(1));
  });

  it("stop() waits for the handler in progress and takes no new notifications", async () => {
    let queued = () => {};
    enqueueSync.mockImplementation(() => new Promise((resolve) => (queued = resolve)));
    const running = subscription.notify(OWNER);
    await vi.waitFor(() => expect(enqueueSync).toHaveBeenCalledTimes(1));

    let stopped = false;
    const stopping = push.stop().then(() => (stopped = true));
    const late = subscription.notify(OWNER);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(subscription.close).toHaveBeenCalledTimes(1);
    expect(late.nack).toHaveBeenCalledTimes(1);
    expect(enqueueSync).toHaveBeenCalledTimes(1);
    expect(stopped).toBe(false);

    queued();
    await stopping;
    expect(running.ack).toHaveBeenCalledTimes(1);
    // The library may still report errors, which must find a listener.
    subscription.emit("error", new Error("late"));
  });

  it("queues nothing if stopped while the mailbox is being looked up", async () => {
    let found = () => {};
    mailboxIdFor.mockImplementation(() => new Promise((resolve) => (found = () => resolve(REF))));
    const message = subscription.notify(OWNER);
    const stopping = push.stop();
    found();
    await stopping;
    expect(enqueueSync).not.toHaveBeenCalled();
    expect(message.nack).toHaveBeenCalledTimes(1);
  });

  it("stop() succeeds even if closing the subscription fails", async () => {
    subscription.close.mockRejectedValue(new Error(OWNER));
    await push.stop();
    expect(entries()).toMatchObject([{ outcome: "subscription_error", code: "pubsub_failed" }]);
  });
});

describe.skipIf(skipDbTests)("createWatches", () => {
  const watch = vi.fn<GmailClient["watch"]>();
  let f: IngestFixture;
  let now: number;
  let watches: ReturnType<typeof createWatches>;

  /** What happens after every sync. */
  const synced = async () => {
    watches.ensure(f.ref);
    await watches.idle();
  };

  beforeAll(async () => {
    f = await createIngestFixture();
  });
  afterAll(() => f?.drop());
  beforeEach(async () => {
    await f.reset();
    f.clientFor.mockReturnValue({ watch } as Partial<GmailClient> as GmailClient);
    watch.mockResolvedValue({ expiresAt: new Date() });
    now = Date.now();
    watches = createWatches({
      db: f.db,
      masterKey: f.masterKey,
      clientFor: f.clientFor,
      topic: TOPIC,
      logger,
      now: () => new Date(now),
    });
  });

  it("renews the watch daily", async () => {
    await synced();
    expect(f.clientFor).toHaveBeenCalledExactlyOnceWith("first-token");
    expect(watch).toHaveBeenCalledExactlyOnceWith(TOPIC);
    now += 23 * HOUR;
    await synced();
    expect(watch).toHaveBeenCalledTimes(1);
    now += HOUR;
    await synced();
    expect(watch).toHaveBeenCalledTimes(2);
    await synced();
    expect(watch).toHaveBeenCalledTimes(2);
  });

  it("asks once when two syncs finish at the same time", async () => {
    watches.ensure(f.ref);
    await synced();
    expect(watch).toHaveBeenCalledTimes(1);
  });

  it.each(["fetch_failed", "auth_revoked"] as const)("logs %s and tries again later", async (code) => {
    watch.mockRejectedValueOnce(new ConnectorError(code));
    await synced();
    expect(entries()).toEqual([
      {
        level: 40,
        time: expect.any(Number),
        job: "watch",
        mailboxId: f.ref.mailboxId,
        outcome: "failed",
        code,
      },
    ]);
    // Only a sync decides that a mailbox needs a new sign-in.
    expect((await f.mailbox())?.status).toBe("active");
    await synced();
    expect(watch).toHaveBeenCalledTimes(1);
    now += HOUR;
    await synced();
    expect(watch).toHaveBeenCalledTimes(2);
  });

  it("watches again at once after a reconnect, with the new token", async () => {
    await synced();
    await withOrg(f.db, f.ref.orgId, (tx) => markNeedsReauth(tx, f.ref.mailboxId, 1));
    now += 48 * HOUR;
    await synced();
    expect(watch).toHaveBeenCalledTimes(1);
    now -= 48 * HOUR;
    await f.connect("second-token");
    await synced();
    expect(watch).toHaveBeenCalledTimes(2);
    expect(f.clientFor).toHaveBeenLastCalledWith("second-token");
  });

  it("stop() waits for the watch in progress and starts no other", async () => {
    let answer = () => {};
    watch.mockImplementation(() => new Promise((resolve) => (answer = () => resolve({ expiresAt: new Date() }))));
    watches.ensure(f.ref);
    await vi.waitFor(() => expect(watch).toHaveBeenCalledTimes(1));
    let stopped = false;
    const stopping = watches.stop().then(() => (stopped = true));
    now += 48 * HOUR;
    watches.ensure({ ...f.ref, mailboxId: REF.mailboxId });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(stopped).toBe(false);
    answer();
    await stopping;
    await synced();
    expect(watch).toHaveBeenCalledTimes(1);
  });
});
