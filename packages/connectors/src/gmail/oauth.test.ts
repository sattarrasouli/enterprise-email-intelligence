import { createHash } from "node:crypto";
import { inspect } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type FakeReply, startFakeGoogle } from "./fake-google.js";
import { GMAIL_SCOPE, OAuthError, runOAuthFlow } from "./oauth.js";

const SECRETS = {
  clientSecret: "client-secret-1",
  accessToken: "access-token-1",
  refreshToken: "refresh-token-1",
  code: "auth-code-1",
};
const GRANT = {
  access_token: SECRETS.accessToken,
  refresh_token: SECRETS.refreshToken,
  expires_in: 3600,
  token_type: "Bearer",
  scope: GMAIL_SCOPE,
};

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(cleanups.splice(0).map((close) => close()));
});

async function start(reply: FakeReply = { body: GRANT }, signal?: AbortSignal) {
  const google = await startFakeGoogle({ "/token": () => reply });
  cleanups.push(google.close);
  let gotUrl: (url: string) => void;
  const shown = new Promise<string>((resolve) => (gotUrl = resolve));
  const flow = runOAuthFlow({
    clientId: "client-id-1",
    clientSecret: SECRETS.clientSecret,
    oauthRootUrl: google.url,
    onUrl: (url) => gotUrl(url),
    ...(signal ? { signal } : {}),
  });
  // Observed by each test; this only stops an early rejection from counting as unhandled.
  flow.catch(() => {});
  const authUrl = new URL(await shown);
  const redirectUri = authUrl.searchParams.get("redirect_uri")!;
  const visit = (params: Record<string, string>, path = "") => {
    const url = new URL(path, redirectUri);
    url.search = new URLSearchParams(params).toString();
    return fetch(url);
  };
  const state = authUrl.searchParams.get("state")!;
  return { google, flow, authUrl, redirectUri, state, visit };
}

const failure = (promise: Promise<unknown>): Promise<Error> =>
  promise.then(
    () => expect.unreachable("expected a rejection"),
    (e: Error) => e,
  );

describe("runOAuthFlow", () => {
  it("asks only for gmail.readonly, offline access and consent", async () => {
    const { flow, authUrl, state, visit } = await start();
    const { redirect_uri, code_challenge, ...rest } = Object.fromEntries(authUrl.searchParams);
    expect(GMAIL_SCOPE).toBe("https://www.googleapis.com/auth/gmail.readonly");
    expect(rest).toEqual({
      client_id: "client-id-1",
      response_type: "code",
      scope: GMAIL_SCOPE,
      access_type: "offline",
      prompt: "consent",
      state,
      code_challenge_method: "S256",
    });
    expect(redirect_uri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/?$/);
    expect(code_challenge).toMatch(/^[\w-]{43}$/);
    expect(state.length).toBeGreaterThanOrEqual(32);
    await visit({ code: SECRETS.code, state });
    await flow;
  });

  it("sends the user to Google by default", async () => {
    const abort = new AbortController();
    let shown = "";
    const flow = runOAuthFlow({
      clientId: "client-id-1",
      clientSecret: SECRETS.clientSecret,
      signal: abort.signal,
      onUrl: (url) => {
        shown = url;
        abort.abort();
      },
    });
    await expect(flow).rejects.toMatchObject({ code: "aborted" });
    expect(shown).toMatch(/^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?/);
  });

  it("exchanges the code with the PKCE verifier and returns the refresh token", async () => {
    const { google, flow, authUrl, redirectUri, state, visit } = await start();
    await visit({ code: SECRETS.code, state });
    await expect(flow).resolves.toEqual({ refreshToken: SECRETS.refreshToken });
    const sent = new URLSearchParams(google.to("/token")[0]!.body);
    expect(sent.get("grant_type")).toBe("authorization_code");
    expect(sent.get("code")).toBe(SECRETS.code);
    expect(sent.get("redirect_uri")).toBe(redirectUri);
    expect(createHash("sha256").update(sent.get("code_verifier")!).digest("base64url")).toBe(
      authUrl.searchParams.get("code_challenge"),
    );
  });

  it("uses a new state and verifier every time", async () => {
    const [a, b] = await Promise.all([start(), start()]);
    expect(a.state).not.toBe(b.state);
    expect(a.authUrl.searchParams.get("code_challenge")).not.toBe(
      b.authUrl.searchParams.get("code_challenge"),
    );
    await Promise.all([a, b].map((f) => f.visit({ code: SECRETS.code, state: f.state })));
    await Promise.all([a.flow, b.flow]);
  });

  it("answers with a fixed page and closes after one callback", async () => {
    const good = await start();
    const bad = await start();
    const echo = "<script>alert(1)</script>";
    const pages = await Promise.all([
      good.visit({ code: SECRETS.code, state: good.state }),
      bad.visit({ error: echo, state: bad.state, extra: echo }),
    ]);
    const [first, second] = await Promise.all(pages.map((p) => p.text()));
    expect(first).toBe(second);
    expect(first).not.toContain("script");
    await good.flow;
    await failure(bad.flow);
    await expect(good.visit({ code: SECRETS.code, state: good.state })).rejects.toThrow();
    await expect(bad.visit({ code: SECRETS.code, state: bad.state })).rejects.toThrow();
  });

  it("refuses a second callback while the first is being exchanged", async () => {
    const abort = new AbortController();
    const { google, flow, state, visit } = await start("hang", abort.signal);
    await visit({ code: SECRETS.code, state });
    await expect(visit({ code: "other-code", state })).rejects.toThrow();
    await vi.waitFor(() => expect(google.requests).toHaveLength(1));
    abort.abort();
    await failure(flow);
  });

  it("ignores requests that are not the callback", async () => {
    const { flow, state, visit } = await start();
    expect((await visit({}, "/favicon.ico")).status).toBe(404);
    expect((await visit({ code: SECRETS.code, state: "x" }, "/other")).status).toBe(404);
    expect((await visit({})).status).toBe(404);
    await visit({ code: SECRETS.code, state });
    await expect(flow).resolves.toEqual({ refreshToken: SECRETS.refreshToken });
  });

  it.each([{ state: "wrong" }, {}])("rejects a callback with the wrong state: %o", async (state) => {
    const { google, flow, visit } = await start();
    await visit({ code: SECRETS.code, ...state });
    await expect(flow).rejects.toMatchObject({ code: "state_mismatch" });
    expect(google.requests).toHaveLength(0);
    await expect(visit({ code: SECRETS.code })).rejects.toThrow();
  });

  it.each([
    [{ error: "access_denied" }, "access_denied"],
    [{ error: "admin_policy_enforced" }, "consent_failed"],
    [{ code: "" }, "consent_failed"],
  ])("rejects when consent fails: %o", async (params, code) => {
    const { google, flow, state, visit } = await start();
    await visit({ ...params, state } as Record<string, string>);
    await expect(flow).rejects.toMatchObject({ code });
    expect(google.requests).toHaveLength(0);
  });

  it("rejects when Google returns no refresh token", async () => {
    const { flow, state, visit } = await start({ body: { ...GRANT, refresh_token: undefined } });
    await visit({ code: SECRETS.code, state });
    await expect(flow).rejects.toMatchObject({ code: "no_refresh_token" });
  });

  it.each([undefined, "", "openid email", `${GMAIL_SCOPE}.other`])(
    "rejects when the granted scope is %j",
    async (scope) => {
      const { flow, state, visit } = await start({ body: { ...GRANT, scope } });
      await visit({ code: SECRETS.code, state });
      await expect(flow).rejects.toMatchObject({ code: "scope_not_granted" });
    },
  );

  it("finds the scope among others", async () => {
    const { flow, state, visit } = await start({
      body: { ...GRANT, scope: `openid ${GMAIL_SCOPE}` },
    });
    await visit({ code: SECRETS.code, state });
    await expect(flow).resolves.toEqual({ refreshToken: SECRETS.refreshToken });
  });

  it.each<[string, FakeReply]>([
    ["an OAuth error", { status: 400, body: { error: "invalid_grant", x: SECRETS.accessToken } }],
    ["a server error", { status: 500, body: SECRETS.accessToken }],
    ["a dropped connection", "drop"],
    ["a malformed body", { body: { ...GRANT, refresh_token: 7 } }],
  ])("carries no secret when the exchange fails with %s", async (_name, reply) => {
    const { google, flow, state, visit } = await start(reply);
    await visit({ code: SECRETS.code, state });
    const error = await failure(flow);
    expect(error).toBeInstanceOf(OAuthError);
    expect(error).toMatchObject({ code: "exchange_failed" });
    expect(google.requests).toHaveLength(1);
    const seen = [
      error.message,
      error.stack,
      JSON.stringify(error),
      inspect(error, { showHidden: true, depth: Infinity }),
    ].join("\n");
    for (const secret of [...Object.values(SECRETS), state]) expect(seen).not.toContain(secret);
    expect(error.cause).toBeUndefined();
    expect(Reflect.ownKeys(error).sort()).toEqual(["code", "message", "name", "stack"]);
  });

  it("gives up on the exchange after 30 seconds", async () => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const spy = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => timeout(50));
    const { flow, state, visit } = await start("hang");
    await visit({ code: SECRETS.code, state });
    await expect(flow).rejects.toMatchObject({ code: "exchange_failed" });
    expect(spy).toHaveBeenCalledWith(30_000);
  });

  it("closes the server when aborted while waiting", async () => {
    const abort = new AbortController();
    const { flow, state, visit } = await start(undefined, abort.signal);
    abort.abort();
    await expect(flow).rejects.toMatchObject({ code: "aborted" });
    await expect(visit({ code: SECRETS.code, state })).rejects.toThrow();
  });

  it("stops the exchange when aborted", async () => {
    const abort = new AbortController();
    const { google, flow, state, visit } = await start("hang", abort.signal);
    await visit({ code: SECRETS.code, state });
    await vi.waitFor(() => expect(google.requests).toHaveLength(1));
    abort.abort();
    await expect(flow).rejects.toMatchObject({ code: "aborted" });
  });

  it("never shows a URL when already aborted", async () => {
    const onUrl = vi.fn();
    const flow = runOAuthFlow({
      clientId: "client-id-1",
      clientSecret: SECRETS.clientSecret,
      signal: AbortSignal.abort(),
      onUrl,
    });
    await expect(flow).rejects.toMatchObject({ code: "aborted" });
    expect(onUrl).not.toHaveBeenCalled();
  });

  it("never shows a URL when aborted while starting", async () => {
    const onUrl = vi.fn();
    const abort = new AbortController();
    const flow = runOAuthFlow({
      clientId: "client-id-1",
      clientSecret: SECRETS.clientSecret,
      signal: abort.signal,
      onUrl,
    });
    abort.abort();
    await expect(flow).rejects.toMatchObject({ code: "aborted" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(onUrl).not.toHaveBeenCalled();
  });

  it("closes the server when onUrl throws", async () => {
    let redirectUri = "";
    const flow = runOAuthFlow({
      clientId: "client-id-1",
      clientSecret: SECRETS.clientSecret,
      onUrl: (url) => {
        redirectUri = new URL(url).searchParams.get("redirect_uri")!;
        throw new Error("no terminal");
      },
    });
    await expect(flow).rejects.toThrow("no terminal");
    await expect(fetch(redirectUri)).rejects.toThrow();
  });
});
