import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { CodeChallengeMethod, OAuth2Client } from "google-auth-library";
import { z } from "zod";

export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
/** Also allows labels, drafts and inserting mail. Google has no scope for these that leaves out sending. */
export const GMAIL_MODIFY_SCOPE = "https://www.googleapis.com/auth/gmail.modify";
export type GmailScope = typeof GMAIL_SCOPE | typeof GMAIL_MODIFY_SCOPE;

const REQUEST_TIMEOUT_MS = 30_000;
/** The same for every outcome, and never built from the request. */
const CALLBACK_PAGE = "You can close this window and go back to the terminal.";

export type OAuthErrorCode =
  | "aborted"
  | "access_denied"
  | "consent_failed"
  | "state_mismatch"
  | "exchange_failed"
  | "scope_not_granted"
  | "no_refresh_token"
  | "listen_failed";

/** Carries only a code: the original error may hold the client secret or a token. */
export class OAuthError extends Error {
  readonly code: OAuthErrorCode;

  constructor(code: OAuthErrorCode) {
    super(code);
    this.name = "OAuthError";
    this.code = code;
  }
}

export interface OAuthClientOptions {
  clientId: string;
  clientSecret: string;
  /** Replaces Google's consent and token hosts, for tests. */
  oauthRootUrl?: string | undefined;
}

/** An auth client for one mailbox. Its transporter also carries that mailbox's Gmail requests. */
export function createAuthClient(
  o: OAuthClientOptions & { redirectUri?: string; signal?: AbortSignal | undefined },
): OAuth2Client {
  const auth = new OAuth2Client({
    clientId: o.clientId,
    clientSecret: o.clientSecret,
    ...(o.redirectUri ? { redirectUri: o.redirectUri } : {}),
    ...(o.oauthRootUrl
      ? {
          endpoints: {
            oauth2AuthBaseUrl: new URL("/o/oauth2/v2/auth", o.oauthRootUrl).href,
            oauth2TokenUrl: new URL("/token", o.oauthRootUrl).href,
            oauth2RevokeUrl: new URL("/revoke", o.oauthRootUrl).href,
          },
        }
      : {}),
    transporterOptions: { timeout: REQUEST_TIMEOUT_MS, ...(o.signal ? { signal: o.signal } : {}) },
    // Leaves out the library's debug logging, which can print tokens and message bodies.
    useAuthRequestParameters: false,
  });
  // Token requests turn retries on themselves, so a default would not disable them.
  auth.transporter.interceptors.request.add({
    resolved: async (config) => {
      config.retry = false;
      delete config.retryConfig;
      return config;
    },
  });
  return auth;
}

/** Waits for the one redirect from Google and returns its code. Stops listening once it arrives. */
function receiveCode(server: Server, state: string, showUrl: () => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const settle = (params: URLSearchParams) => {
      const error = params.get("error");
      const code = params.get("code");
      if (params.get("state") !== state) reject(new OAuthError("state_mismatch"));
      else if (error === "access_denied") reject(new OAuthError("access_denied"));
      else if (error !== null || !code) reject(new OAuthError("consent_failed"));
      else resolve(code);
    };
    let received = false;
    server.on("request", (req, res) => {
      const url = URL.parse(`http://127.0.0.1${req.url}`);
      const isCallback =
        req.method === "GET" &&
        url?.pathname === "/" &&
        ["code", "error", "state"].some((name) => url.searchParams.has(name));
      res.setHeader("connection", "close");
      if (received || !isCallback) {
        res.writeHead(404).end();
        return;
      }
      received = true;
      server.close();
      // Settling ends the flow and its connections, so the page has to be out first.
      res.once("close", () => settle(url.searchParams));
      res
        .writeHead(200, {
          "content-type": "text/plain; charset=utf-8",
          "cache-control": "no-store",
          "referrer-policy": "no-referrer",
        })
        .end(CALLBACK_PAGE);
    });
    showUrl();
  });
}

const TokensSchema = z.object({
  refresh_token: z.string().min(1).optional(),
  scope: z.string().optional(),
});

async function exchangeCode(
  auth: OAuth2Client,
  code: string,
  codeVerifier: string,
): Promise<z.infer<typeof TokensSchema>> {
  try {
    const { tokens } = await auth.getToken({ code, codeVerifier });
    return TokensSchema.parse(tokens);
  } catch {
    throw new OAuthError("exchange_failed");
  }
}

async function listen(server: Server): Promise<string> {
  try {
    await once(server.listen(0, "127.0.0.1"), "listening");
  } catch {
    throw new OAuthError("listen_failed");
  }
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function connect(
  server: Server,
  o: OAuthClientOptions & { scope?: GmailScope; onUrl(url: string): void; signal?: AbortSignal | undefined },
): Promise<{ refreshToken: string }> {
  const redirectUri = await listen(server);
  const auth = createAuthClient({ ...o, redirectUri });
  const { codeVerifier, codeChallenge } = await auth.generateCodeVerifierAsync();
  const state = randomBytes(32).toString("base64url");
  const url = auth.generateAuthUrl({
    scope: o.scope ?? GMAIL_SCOPE,
    access_type: "offline",
    // Google returns a refresh token only on a fresh consent.
    prompt: "consent",
    state,
    code_challenge_method: CodeChallengeMethod.S256,
    code_challenge: codeChallenge!,
  });

  const code = await receiveCode(server, state, () => {
    if (!o.signal?.aborted) o.onUrl(url);
  });
  const tokens = await exchangeCode(auth, code, codeVerifier);
  // The user can untick the scope on Google's consent screen.
  if (!tokens.scope?.split(" ").includes(o.scope ?? GMAIL_SCOPE)) throw new OAuthError("scope_not_granted");
  if (!tokens.refresh_token) throw new OAuthError("no_refresh_token");
  return { refreshToken: tokens.refresh_token };
}

/**
 * Gets a refresh token through the user's browser. `onUrl` receives the consent page to open; Google
 * then redirects to a server on 127.0.0.1 that lives only as long as this call. Rejects with
 * `OAuthError`, or with whatever `onUrl` throws.
 */
export async function runOAuthFlow(
  o: OAuthClientOptions & { scope?: GmailScope; onUrl(url: string): void; signal?: AbortSignal | undefined },
): Promise<{ refreshToken: string }> {
  if (o.signal?.aborted) throw new OAuthError("aborted");
  const server = createServer();
  let onAbort = () => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(new OAuthError("aborted"));
  });
  o.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    // `aborted` comes first, so it wins over the failure that the abort causes in the exchange.
    return await Promise.race([aborted, connect(server, o)]);
  } finally {
    o.signal?.removeEventListener("abort", onAbort);
    server.close();
    server.closeAllConnections();
  }
}
