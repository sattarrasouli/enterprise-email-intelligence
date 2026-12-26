import { inspect } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConnectorError, type ConnectorErrorCode } from "../errors.js";
import { createGmailClient, type GmailClient } from "./client.js";
import { type FakeReply, type FakeRoutes, startFakeGoogle } from "./fake-google.js";

// The auth library reads this once, when it is first imported.
vi.hoisted(() => {
  process.env.GOOGLE_SDK_NODE_LOGGING = "*";
});

const SECRETS = {
  clientId: "client-id-1",
  clientSecret: "client-secret-1",
  refreshToken: "refresh-token-1",
  accessToken: "access-token-1",
  address: "marco.rossi@example.com",
  body: "Colloquio riservato",
};
const ME = "/gmail/v1/users/me";
const TOKEN: FakeReply = {
  body: { access_token: SECRETS.accessToken, expires_in: 3600, token_type: "Bearer" },
};

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(cleanups.splice(0).map((close) => close()));
});

async function setup(routes: FakeRoutes) {
  const google = await startFakeGoogle({ "/token": () => TOKEN, ...routes });
  cleanups.push(google.close);
  const client = createGmailClient({
    clientId: SECRETS.clientId,
    clientSecret: SECRETS.clientSecret,
    refreshToken: SECRETS.refreshToken,
    rootUrl: google.url,
    oauthRootUrl: google.url,
  });
  return { google, client };
}

const failure = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => expect.unreachable("expected a rejection"),
    (e: unknown) => e,
  );

const collect = async (ids: AsyncIterable<string>): Promise<string[]> => {
  const all: string[] = [];
  for await (const id of ids) all.push(id);
  return all;
};

const apiError = (status: number, reason: string, details: unknown[] = []): FakeReply => ({
  status,
  body: {
    error: {
      code: status,
      message: `${SECRETS.body} ${SECRETS.address}`,
      errors: [{ message: SECRETS.body, domain: "global", reason }],
      details,
    },
  },
});

const added = (...ids: string[]) => ({
  messagesAdded: ids.map((id) => ({ message: { id, threadId: `t-${id}` } })),
});

describe("getProfile", () => {
  it("returns the address and the history id as a string", async () => {
    const historyId = "98765432109876543210";
    const { google, client } = await setup({
      [`${ME}/profile`]: () => ({ body: { emailAddress: SECRETS.address, historyId } }),
    });
    await expect(client.getProfile()).resolves.toEqual({ email: SECRETS.address, historyId });
    expect(google.to(`${ME}/profile`)[0]!.headers.authorization).toBe(
      `Bearer ${SECRETS.accessToken}`,
    );
    const token = new URLSearchParams(google.to("/token")[0]!.body);
    expect(token.get("grant_type")).toBe("refresh_token");
    expect(token.get("refresh_token")).toBe(SECRETS.refreshToken);
  });

  it("reuses the access token between calls", async () => {
    const { google, client } = await setup({
      [`${ME}/profile`]: () => ({ body: { emailAddress: SECRETS.address, historyId: "1" } }),
    });
    await client.getProfile();
    await client.getProfile();
    expect(google.to("/token")).toHaveLength(1);
  });
});

describe("listMessageIds", () => {
  it("follows every page and passes the query", async () => {
    const { google, client } = await setup({
      [`${ME}/messages`]: ({ query }) =>
        query.get("pageToken") === "p2"
          ? { body: { messages: [{ id: "c", threadId: "t" }] } }
          : { body: { messages: [{ id: "a" }, { id: "b" }], nextPageToken: "p2" } },
    });
    await expect(collect(client.listMessageIds("after:123 -in:chats"))).resolves.toEqual([
      "a",
      "b",
      "c",
    ]);
    const pages = google.to(`${ME}/messages`);
    expect(pages.map((r) => r.query.get("q"))).toEqual(Array(2).fill("after:123 -in:chats"));
    expect(pages[0]!.query.get("maxResults")).toBe("500");
  });

  it("yields nothing when no message matches", async () => {
    const { client } = await setup({
      [`${ME}/messages`]: () => ({ body: { resultSizeEstimate: 0 } }),
    });
    await expect(collect(client.listMessageIds("x"))).resolves.toEqual([]);
  });

  it("fetches the next page only when it is needed", async () => {
    const { google, client } = await setup({
      [`${ME}/messages`]: () => ({ body: { messages: [{ id: "a" }], nextPageToken: "p2" } }),
    });
    for await (const id of client.listMessageIds("x")) {
      expect(id).toBe("a");
      break;
    }
    expect(google.to(`${ME}/messages`)).toHaveLength(1);
  });
});

describe("listHistory", () => {
  it("follows every history page and returns unique added ids", async () => {
    const { google, client } = await setup({
      [`${ME}/history`]: ({ query }) =>
        query.get("pageToken") === "p2"
          ? { body: { history: [{ id: "12", ...added("b", "c") }], historyId: "21" } }
          : {
              body: {
                history: [{ id: "11", ...added("a", "b") }],
                historyId: "20",
                nextPageToken: "p2",
              },
            },
    });
    await expect(client.listHistory("10")).resolves.toEqual({
      addedIds: ["a", "b", "c"],
      historyId: "21",
    });
    const [first, second] = google.to(`${ME}/history`);
    expect(Object.fromEntries(first!.query)).toEqual({
      startHistoryId: "10",
      historyTypes: "messageAdded",
      maxResults: "500",
    });
    expect(second!.query.get("startHistoryId")).toBe("10");
    expect(second!.query.get("pageToken")).toBe("p2");
  });

  it("accepts pages without history and records without added messages", async () => {
    const { client } = await setup({
      [`${ME}/history`]: ({ query }) =>
        query.get("pageToken") === "p2"
          ? { body: { historyId: "21" } }
          : { body: { history: [{ id: "11" }], historyId: "20", nextPageToken: "p2" } },
    });
    await expect(client.listHistory("10")).resolves.toEqual({ addedIds: [], historyId: "21" });
  });

  it("keeps history ids beyond the safe integer range exact", async () => {
    const { google, client } = await setup({
      [`${ME}/history`]: () => ({ body: { historyId: "98765432109876543211" } }),
    });
    const { historyId } = await client.listHistory("98765432109876543210");
    expect(historyId).toBe("98765432109876543211");
    expect(google.to(`${ME}/history`)[0]!.query.get("startHistoryId")).toBe("98765432109876543210");
  });
});

describe("getMessage", () => {
  const message = { id: "m1", threadId: "t1", internalDate: "1766224800000", raw: "U3ViamVjdA" };

  it("asks for the raw message and returns only the known fields", async () => {
    const { google, client } = await setup({
      [`${ME}/messages/m1`]: () => ({
        body: { ...message, labelIds: ["INBOX"], snippet: SECRETS.body, sizeEstimate: 7 },
      }),
    });
    await expect(client.getMessage("m1")).resolves.toEqual({ ...message, labelIds: ["INBOX"] });
    expect(google.to(`${ME}/messages/m1`)[0]!.query.get("format")).toBe("raw");
  });

  it("treats absent labels as none", async () => {
    const { client } = await setup({ [`${ME}/messages/m1`]: () => ({ body: message }) });
    await expect(client.getMessage("m1")).resolves.toEqual({ ...message, labelIds: [] });
  });
});

describe("watch", () => {
  it("watches the whole mailbox and returns the expiry", async () => {
    const { google, client } = await setup({
      [`${ME}/watch`]: () => ({ body: { historyId: "5", expiration: "1766829600000" } }),
    });
    await expect(client.watch("projects/p/topics/gmail")).resolves.toEqual({
      expiresAt: new Date(1766829600000),
    });
    const [request] = google.to(`${ME}/watch`);
    expect(request!.method).toBe("POST");
    expect(JSON.parse(request!.body)).toEqual({ topicName: "projects/p/topics/gmail" });
  });
});

describe("errors", () => {
  const profile = (c: GmailClient) => c.getProfile();
  const history = (c: GmailClient) => c.listHistory("1");
  const list = (c: GmailClient) => collect(c.listMessageIds(SECRETS.address));
  const get = (c: GmailClient) => c.getMessage("m1");
  const watch = (c: GmailClient) => c.watch("projects/p/topics/gmail");
  const on = (path: string, reply: FakeReply): FakeRoutes => ({ [`${ME}/${path}`]: () => reply });
  const token = (status: number, body: unknown): FakeRoutes => ({
    "/token": () => ({ status, body }),
  });
  const oauthBody = (error: string) => ({ error, error_description: SECRETS.body });
  const scopeDetail = [{ "@type": "ErrorInfo", reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }];

  type Case = [string, FakeRoutes, (c: GmailClient) => Promise<unknown>, ConnectorErrorCode];
  const cases: Case[] = [
    ["history 404", on("history", apiError(404, "notFound")), history, "history_expired"],
    ["message 404", on("messages/m1", apiError(404, "notFound")), get, "not_found"],
    ["profile 404", on("profile", apiError(404, "notFound")), profile, "fetch_failed"],
    ["watch 404", on("watch", apiError(404, "notFound")), watch, "fetch_failed"],
    ["list 429", on("messages", apiError(429, "rateLimitExceeded")), list, "rate_limited"],
    ["429 without a JSON body", on("messages", { status: 429, body: "no" }), list, "rate_limited"],
    ...["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded", "dailyLimitExceeded"].map(
      (r): Case => [`403 ${r}`, on("messages/m1", apiError(403, r)), get, "rate_limited"],
    ),
    ["403 accessNotConfigured", on("profile", apiError(403, "accessNotConfigured")), profile, "fetch_failed"],
    ["403 without a JSON body", on("profile", { status: 403, body: "no" }), profile, "fetch_failed"],
    ["403 insufficientPermissions", on("profile", apiError(403, "insufficientPermissions")), profile, "auth_revoked"],
    ["403 scope detail", on("profile", apiError(403, "forbidden", scopeDetail)), profile, "auth_revoked"],
    ["401", on("profile", apiError(401, "authError")), profile, "auth_revoked"],
    ["500", on("messages/m1", apiError(500, "backendError")), get, "fetch_failed"],
    ["dropped connection", on("messages/m1", "drop"), get, "fetch_failed"],
    ["HTML instead of JSON", on("profile", { body: SECRETS.body }), profile, "fetch_failed"],
    ["invalid message", on("messages/m1", { body: { id: "m1", raw: SECRETS.body } }), get, "fetch_failed"],
    ["numeric history id", on("history", { body: { historyId: 21 } }), history, "fetch_failed"],
    ["expiry out of range", on("watch", { body: { expiration: "9".repeat(30) } }), watch, "fetch_failed"],
    ["token invalid_grant", token(400, oauthBody("invalid_grant")), profile, "auth_revoked"],
    ["token invalid_client", token(401, oauthBody("invalid_client")), profile, "fetch_failed"],
    ["token 404", token(404, "no"), history, "fetch_failed"],
    ["token 429", token(429, "no"), profile, "rate_limited"],
    ["token 500", token(500, SECRETS.body), profile, "fetch_failed"],
    ["token missing", token(200, { note: SECRETS.body }), profile, "fetch_failed"],
  ];

  it.each(cases)("maps errors to codes: %s", async (_name, routes, call, code) => {
    const { google, client } = await setup(routes);
    const error = await failure(call(client));
    expect(error).toBeInstanceOf(ConnectorError);
    expect(error).toMatchObject({ code });
    // One request each: BullMQ owns retrying.
    const [path] = Object.keys(routes);
    expect(google.to(path!)).toHaveLength(1);
  });

  it.each(cases)("error text carries no token, address or response body: %s", async (_n, routes, call) => {
    const { client } = await setup(routes);
    const error = (await failure(call(client))) as Error;
    const seen = [
      error.message,
      error.stack,
      String(error),
      JSON.stringify(error),
      inspect(error, { showHidden: true, depth: Infinity }),
    ].join("\n");
    for (const secret of Object.values(SECRETS)) expect(seen).not.toContain(secret);
    expect(error.cause).toBeUndefined();
    expect(Reflect.ownKeys(error).sort()).toEqual(["code", "message", "name", "stack"]);
  });

  it.each([
    ["Gmail", `${ME}/profile`],
    ["the token endpoint", "/token"],
  ])("gives up on %s after 30 seconds", async (_name, path) => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const spy = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      expect(ms).toBe(30_000);
      return timeout(path === "/token" || spy.mock.calls.length > 1 ? 50 : 5_000);
    });
    const { google, client } = await setup({ [path]: () => "hang" });
    await expect(client.getProfile()).rejects.toMatchObject({ code: "fetch_failed" });
    expect(google.to(path)).toHaveLength(1);
  });

  it("maps an unreachable server to fetch_failed", async () => {
    const { google, client } = await setup({});
    await google.close();
    cleanups.length = 0;
    await expect(client.getProfile()).rejects.toMatchObject({ code: "fetch_failed" });
  });

  it("keeps Google's debug logging away from tokens and mail", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const body = { emailAddress: SECRETS.address, historyId: "1" };
    const { client } = await setup(on("profile", { body }));
    await client.getProfile();
    expect(log).not.toHaveBeenCalled();
  });
});
