import { randomBytes } from "node:crypto";
import { type GoogleWebAuth, OAuthError } from "@eei/connectors";
import {
  addUser, createOrg, type Db, getDataKey, insertInsight, insertSanitized, listAudit, type Role, saveTokens, withOrg,
} from "@eei/db";
import { createTestDb, skipDbTests } from "@eei/db/testing";
import { ThreadTokens } from "@eei/pii";
import { markSanitized } from "@eei/core/internal";
import type { FastifyInstance, InjectOptions } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "./app.js";
import type { RequestLog } from "./context.js";

const ORIGIN = "https://mail.acme.example";
const masterKey = randomBytes(32);
const consent = { state: "state-1", codeVerifier: "v", nonce: "n", url: "https://accounts.example/consent" };

describe.skipIf(skipDbTests)("API", () => {
  let test: Awaited<ReturnType<typeof createTestDb>>;
  let db: Db;
  let app: FastifyInstance;
  let orgId: string;
  let logs: RequestLog[];
  let n = 0;
  /** The Google account and mailbox that the next consent is given with. */
  let account = "";
  const google = {
    startSignIn: vi.fn(async () => consent),
    finishSignIn: vi.fn<GoogleWebAuth["finishSignIn"]>(async () => ({ sub: `sub-${account}`, email: account })),
    startMailbox: vi.fn(async () => consent),
    finishMailbox: vi.fn<GoogleWebAuth["finishMailbox"]>(async () => ({ refreshToken: "refresh-secret" })),
    revoke: vi.fn(async () => {}),
  };
  const mail = (name: string) => `${name}${n}@acme.example`;

  class Browser {
    readonly cookies = new Map<string, string>();
    async send(method: InjectOptions["method"], url: string, body?: object, headers: Record<string, string> = { origin: ORIGIN }) {
      const response = await app.inject({
        method: method!, url: `/api${url}`, headers, cookies: Object.fromEntries(this.cookies), ...(body && { payload: body }),
      });
      for (const { name, value } of response.cookies) {
        if (value) this.cookies.set(name, value);
        else this.cookies.delete(name);
      }
      return response;
    }
    get = (url: string) => this.send("GET", url);
    async consentTo(start: string, email: string) {
      account = email;
      await this.get(start);
      return (await this.get("/auth/callback?state=state-1&code=c")).headers.location;
    }
  }
  const signIn = async (name: string) => {
    const browser = new Browser();
    expect(await browser.consentTo("/auth/login", mail(name))).toBe(`${ORIGIN}/`);
    return browser;
  };
  const invite = (name: string, role: Role) => withOrg(db, orgId, (tx) => addUser(tx, { email: mail(name), role }));

  /** Ada, an owner, with a mailbox that holds one message from "Marco Rossi". */
  async function adaWithMail() {
    const ada = await signIn("ada");
    expect(await ada.consentTo("/mailboxes/connect", mail("ada"))).toBe(`${ORIGIN}/mailboxes?connected=1`);
    const [box] = (await ada.get("/mailboxes")).json<{ mailboxes: { mailboxId: string }[] }>().mailboxes;
    const mailboxId = box!.mailboxId;
    const s = markSanitized;
    await withOrg(db, orgId, async (tx) => {
      const tokens = new ThreadTokens();
      tokens.tokenFor("PERSON", "Marco Rossi");
      await saveTokens(tx, mailboxId, "t1", tokens, await getDataKey(tx, masterKey));
      const from = { display: s("[PERSON_1]"), domain: "b.example", internal: false };
      await insertSanitized(
        tx,
        { mailboxId, messageId: "m1", threadId: "t1", from, to: [], cc: [], subject: s("Invoice"), text: s("Hi, [PERSON_1] here"), receivedAt: "2026-01-02T03:04:05.000Z", labels: [] },
        "hash",
      );
    });
    const { messages } = (await ada.get("/messages")).json<{ messages: { id: string }[] }>();
    const id = messages[0]!.id;
    await withOrg(db, orgId, (tx) =>
      insertInsight(tx, { mailboxId, messageId: id, model: "x" }, {
        category: "billing", priority: 1, summary: s("[PERSON_1] sent an invoice"), actionItems: [s("Pay [PERSON_1]")], deadlines: [], needsReply: true, confidence: 1,
      }),
    );
    return { ada, mailboxId, id };
  }

  beforeAll(async () => {
    test = await createTestDb();
    db = test.db;
    app = await buildApp({
      db, google,
      config: { masterKey, webOrigin: ORIGIN, gmailActions: false, models: { analyze: "ollama:a", draft: null, choices: ["ollama:a", "ollama:b"] } },
      clientFor: () => ({ getProfile: async () => ({ email: account, historyId: "1" }) }),
      log: (entry) => logs.push(entry),
    });
  });
  afterAll(async () => {
    await app?.close();
    await test?.drop();
  });
  beforeEach(async () => {
    n++;
    logs = [];
    vi.clearAllMocks();
    orgId = (await createOrg(db, "Acme", masterKey)).orgId;
    await invite("ada", "owner");
    await invite("bruno", "admin");
    await invite("carla", "member");
  });

  it("lets only invited people in, and answers nothing to others", async () => {
    const stranger = new Browser();
    expect(await stranger.consentTo("/auth/login", "stranger@b.example")).toBe(`${ORIGIN}/?error=not_invited`);
    for (const url of ["/me", "/mailboxes", "/messages", "/digests", "/org", "/org/audit", "/org/usage", "/me/export", "/mailboxes/connect"]) {
      expect((await stranger.get(url)).statusCode, url).toBe(401);
    }
    const ada = await signIn("ada");
    expect((await ada.get("/me")).json()).toMatchObject({ email: mail("ada"), role: "owner" });
    const session = ada.cookies.get("eei_session")!;
    await ada.send("POST", "/auth/logout");
    ada.cookies.set("eei_session", session);
    expect((await ada.get("/me")).statusCode).toBe(401);
  });

  it("sets a session cookie that scripts and other sites cannot use", async () => {
    account = mail("ada");
    const browser = new Browser();
    await browser.get("/auth/login");
    const { cookies } = await browser.get("/auth/callback?state=state-1&code=c");
    expect(cookies.find((c) => c.name === "eei_session")).toMatchObject({ httpOnly: true, secure: true, sameSite: "Lax", path: "/" });
  });

  it("refuses a return from Google that this browser did not start", async () => {
    const browser = new Browser();
    expect((await browser.get("/auth/callback?state=state-1&code=c")).headers.location).toBe(`${ORIGIN}/?error=sign_in_expired`);
    await browser.get("/auth/login");
    expect((await browser.get("/auth/callback?state=other&code=c")).headers.location).toBe(`${ORIGIN}/?error=sign_in_expired`);
    expect(google.finishSignIn).not.toHaveBeenCalled();
    // A mailbox consent started by one person and finished by another.
    const ada = await signIn("ada");
    await ada.get("/mailboxes/connect");
    ada.cookies.set("eei_session", (await signIn("carla")).cookies.get("eei_session")!);
    expect((await ada.get("/auth/callback?state=state-1&code=c")).headers.location).toBe(`${ORIGIN}/mailboxes?error=sign_in_expired`);
  });

  it("refuses changes that come from another site", async () => {
    const ada = await signIn("ada");
    for (const headers of [{ origin: "https://evil.example" }, {}]) {
      expect((await ada.send("POST", "/auth/logout", undefined, headers as Record<string, string>)).statusCode).toBe(403);
    }
    expect((await ada.get("/me")).statusCode).toBe(200);
  });

  it("shows tokens until revealed, and records who revealed", async () => {
    const { ada, id } = await adaWithMail();
    const plain = await ada.get(`/messages/${id}`);
    expect(plain.json()).toMatchObject({ message: { text: "Hi, [PERSON_1] here", category: "billing" } });
    expect(plain.body).not.toContain("Marco");
    expect((await ada.send("POST", `/messages/${id}/reveal`)).json()).toEqual({
      revealed: {
        from: "Marco Rossi", subject: "Invoice", text: "Hi, Marco Rossi here", summary: "Marco Rossi sent an invoice",
        actionItems: ["Pay Marco Rossi"], deadlines: [], complete: true,
      },
    });
    const [entry] = await withOrg(db, orgId, (tx) => listAudit(tx, { limit: 1, offset: 0 }));
    expect(entry).toMatchObject({ action: "message.revealed", subjectId: id, actorEmail: mail("ada") });
    expect(JSON.stringify(logs)).not.toMatch(/Marco|acme|state-1/);
    expect(logs.at(-1)).toMatchObject({ route: "/api/messages/:id/reveal", status: 200 });
  });

  it("keeps an admin away from others' mail until it is shared with them", async () => {
    const { ada, mailboxId, id } = await adaWithMail();
    const bruno = await signIn("bruno");
    expect((await bruno.get("/messages")).json()).toEqual({ messages: [], next: null });
    expect((await bruno.get(`/messages/${id}`)).statusCode).toBe(404);
    expect((await bruno.send("POST", `/messages/${id}/reveal`)).statusCode).toBe(404);
    expect((await bruno.send("DELETE", `/mailboxes/${mailboxId}`)).statusCode).toBe(404);
    expect((await bruno.get("/org")).json()).toMatchObject({ mailboxes: [{ email: mail("ada"), messages: 1 }] });

    await ada.send("POST", `/mailboxes/${mailboxId}/grants`, { email: mail("bruno") });
    expect((await bruno.send("POST", `/messages/${id}/reveal`)).statusCode).toBe(200);
    // Reading is all that is shared.
    expect((await bruno.send("DELETE", `/mailboxes/${mailboxId}`)).statusCode).toBe(403);
    expect((await bruno.send("POST", `/mailboxes/${mailboxId}/grants`, { email: mail("carla") })).statusCode).toBe(403);
    expect(await bruno.consentTo("/mailboxes/connect", mail("ada"))).toBe(`${ORIGIN}/mailboxes?error=mailbox_taken`);
  });

  it("lets admins add categories and choose among the offered models", async () => {
    const { ada, id } = await adaWithMail();
    const settings = { categories: [{ id: "x_visits", name: "Site visits" }], models: { analyze: "ollama:b", draft: null } };
    expect((await ada.send("PUT", "/org/settings", { ...settings, models: { analyze: "ollama:c", draft: null } })).statusCode).toBe(400);
    expect((await ada.send("PUT", "/org/settings", settings)).statusCode).toBe(200);
    expect((await ada.get("/org")).json()).toMatchObject({ settings, models: { analyze: "ollama:a", choices: ["ollama:a", "ollama:b"] } });
    expect((await ada.get("/me")).json()).toMatchObject({ categories: [{ id: "x_visits", name: "Site visits" }] });
    const label = { category: "x_visits", priority: 1, needsReply: true, missedDirect: 0, missedOther: 0, hiddenWrongly: 0 };
    expect((await ada.send("PUT", `/messages/${id}/label`, label)).statusCode).toBe(200);
    expect((await ada.get("/messages?category=x_visits")).json()).toMatchObject({ messages: [] });
    expect((await ada.get("/messages?category=nonsense")).statusCode).toBe(400);
  });

  it("measures quality from labels, showing admins only totals", async () => {
    const { ada, id } = await adaWithMail();
    const bruno = await signIn("bruno");
    const label = { category: "sales", priority: 1, needsReply: true, missedDirect: 1, missedOther: 0, hiddenWrongly: 0 };
    expect((await bruno.get("/pilot/next")).json()).toEqual({ message: null });
    expect((await bruno.send("PUT", `/messages/${id}/label`, label)).statusCode).toBe(404);
    expect((await bruno.get("/org/pilot")).json()).toMatchObject({ result: { messages: 0, category: null, precision: null } });

    expect((await ada.get("/pilot/next")).json()).toMatchObject({ message: { id } });
    expect((await ada.send("PUT", `/messages/${id}/label`, { ...label, hiddenWrongly: 2 })).statusCode).toBe(400);
    expect((await ada.send("PUT", `/messages/${id}/label`, label)).statusCode).toBe(200);
    expect((await ada.get("/pilot/next")).json()).toEqual({ message: null });
    expect((await bruno.get("/org/pilot")).json()).toEqual({
      result: { messages: 1, category: 0, priority: 1, needsReply: 1, directRecall: 0.5, otherRecall: null, precision: 1 },
    });
  });

  it("filters and pages messages", async () => {
    const { ada, id } = await adaWithMail();
    const count = async (query: string) => (await ada.get(`/messages?${query}`)).json<{ messages: unknown[] }>().messages.length;
    expect(await count("category=billing&priority=1&needsReply=true")).toBe(1);
    expect(await count("needsReply=false")).toBe(0);
    expect(await count(`after=${Date.parse("2026-01-02T03:04:05.000Z")}_${id}`)).toBe(0);
    expect(await count(`after=${Date.parse("2026-01-02T03:04:05.001Z")}_${id}`)).toBe(1);
    expect((await ada.get("/messages?priority=9")).statusCode).toBe(400);
  });

  it("limits what each role may change", async () => {
    const [bruno, carla] = [await signIn("bruno"), await signIn("carla")];
    for (const url of ["/org", "/org/usage", "/org/audit"]) {
      expect((await carla.get(url)).statusCode).toBe(403);
      expect((await bruno.get(url)).statusCode).toBe(200);
    }
    const { people } = (await bruno.get("/org")).json<{ people: { userId: string; role: Role }[] }>();
    const idOf = (role: Role) => people.find((p) => p.role === role)!.userId;
    expect((await bruno.send("POST", "/org/people", { email: mail("dora"), role: "owner" })).statusCode).toBe(403);
    expect((await bruno.send("PUT", `/org/people/${idOf("owner")}/role`, { role: "member" })).statusCode).toBe(403);
    expect((await bruno.send("DELETE", `/org/people/${idOf("owner")}`)).statusCode).toBe(403);
    expect((await bruno.send("POST", "/org/people", { email: mail("carla"), role: "member" })).statusCode).toBe(409);
    expect((await bruno.send("DELETE", `/org/people/${idOf("member")}`)).statusCode).toBe(200);
    // Counts at once, not at the next sign-in.
    expect((await carla.get("/me")).statusCode).toBe(401);

    const ada = await signIn("ada");
    const demoted = await ada.send("PUT", `/org/people/${idOf("owner")}/role`, { role: "member" });
    expect([demoted.statusCode, demoted.json()]).toEqual([409, { error: "last_owner" }]);
  });

  it("saves settings only when they are valid", async () => {
    const { ada, mailboxId } = await adaWithMail();
    expect((await ada.send("PUT", "/org/settings", { vaultRetentionDays: 0 })).statusCode).toBe(400);
    await ada.send("PUT", "/org/settings", { labelPrefix: "Mail", drafts: false });
    expect((await ada.get("/org")).json()).toMatchObject({ settings: { labelPrefix: "Mail", drafts: false, vaultRetentionDays: 30 } });
    await ada.send("PUT", `/mailboxes/${mailboxId}/settings`, { digestTime: "06:00", language: "it" });
    expect((await ada.get("/mailboxes")).json()).toMatchObject({ mailboxes: [{ settings: { digestTime: "06:00", language: "it" }, isOwner: true }] });
  });

  it("exports everything about a person, and deletes it", async () => {
    const { ada } = await adaWithMail();
    const lines = (await ada.get("/me/export")).body.trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines.map((l) => l.type)).toEqual(["user", "mailbox", "message"]);
    expect(lines[2]).toMatchObject({ text: "Hi, Marco Rossi here" });
    expect(JSON.stringify(lines)).not.toMatch(/refresh-secret|googleSub/);

    expect((await ada.send("DELETE", "/me", { confirm: "yes" })).json()).toEqual({ error: "not_confirmed" });
    expect((await ada.send("DELETE", "/me", { confirm: mail("ada") })).json()).toEqual({ error: "last_owner" });
    const { userId } = (await invite("dora", "owner"))!;
    expect((await ada.send("DELETE", "/me", { confirm: mail("ada") })).statusCode).toBe(200);
    expect(google.revoke).toHaveBeenCalledWith("refresh-secret");
    expect((await ada.get("/me")).statusCode).toBe(401);
    const dora = await signIn("dora");
    expect((await dora.get("/org")).json()).toMatchObject({ mailboxes: [], people: [{ email: mail("bruno") }, { email: mail("carla") }, { userId }] });
  });

  it("hides the reason of a failure", async () => {
    const ada = await signIn("ada");
    google.finishMailbox.mockRejectedValueOnce(new OAuthError("no_refresh_token"));
    expect(await ada.consentTo("/mailboxes/connect", mail("ada"))).toBe(`${ORIGIN}/mailboxes?error=no_refresh_token`);
    google.finishMailbox.mockRejectedValueOnce(new Error("Marco Rossi"));
    expect(await ada.consentTo("/mailboxes/connect", mail("ada"))).toBe(`${ORIGIN}/mailboxes?error=internal`);
    expect(logs.at(-1)).toMatchObject({ code: "internal" });
    expect((await ada.get("/messages/not-an-id")).json()).toEqual({ error: "invalid_input" });
  });
});
