import { randomBytes } from "node:crypto";
import { CodeChallengeMethod } from "google-auth-library";
import { z } from "zod";
import { createAuthClient, type GmailScope, type OAuthClientOptions, OAuthError } from "./oauth.js";

/** What has to be kept, out of the user's reach, between sending the browser to Google and its return. */
export type Consent = { state: string; codeVerifier: string; nonce: string };
export type ConsentRequest = Consent & { url: string };
export type GoogleIdentity = { sub: string; email: string };

/** Google sign-in and mailbox consent for a web server. Rejects only with `OAuthError`. */
export interface GoogleWebAuth {
  startSignIn(): Promise<ConsentRequest>;
  finishSignIn(code: string, consent: Consent): Promise<GoogleIdentity>;
  startMailbox(scope: GmailScope, loginHint: string): Promise<ConsentRequest>;
  finishMailbox(code: string, consent: Consent, scope: GmailScope): Promise<{ refreshToken: string }>;
  /** Best effort; never rejects. */
  revoke(refreshToken: string): Promise<void>;
}

const IdentitySchema = z.object({
  iss: z.enum(["https://accounts.google.com", "accounts.google.com"]),
  aud: z.string(),
  exp: z.number(),
  nonce: z.string(),
  sub: z.string().min(1),
  email: z.email(),
  email_verified: z.literal(true),
});

export function createGoogleWebAuth(o: OAuthClientOptions & { redirectUri: string }): GoogleWebAuth {
  async function start(scope: string, extra: Record<string, string>): Promise<ConsentRequest> {
    const auth = createAuthClient(o);
    const { codeVerifier, codeChallenge } = await auth.generateCodeVerifierAsync();
    const state = randomBytes(32).toString("base64url");
    const nonce = randomBytes(32).toString("base64url");
    const url = auth.generateAuthUrl({
      scope,
      state,
      code_challenge_method: CodeChallengeMethod.S256,
      code_challenge: codeChallenge!,
      ...extra,
      ...(extra.nonce !== undefined && { nonce }),
    });
    return { url, state, codeVerifier, nonce };
  }

  async function exchange(code: string, codeVerifier: string) {
    try {
      return (await createAuthClient(o).getToken({ code, codeVerifier })).tokens;
    } catch {
      throw new OAuthError("exchange_failed");
    }
  }

  return {
    startSignIn: () => start("openid email", { nonce: "", prompt: "select_account" }),

    async finishSignIn(code, consent) {
      const { id_token } = await exchange(code, consent.codeVerifier);
      const identity = IdentitySchema.safeParse(readClaims(id_token)).data;
      // The token came from Google itself over TLS, which stands in for its signature (OpenID Connect 3.1.3.7).
      const isValid =
        identity?.aud === o.clientId && identity.nonce === consent.nonce && identity.exp * 1000 > Date.now();
      if (!identity || !isValid) throw new OAuthError("exchange_failed");
      return { sub: identity.sub, email: identity.email };
    },

    startMailbox: (scope, loginHint) =>
      // Google returns a refresh token only on a fresh consent.
      start(scope, { access_type: "offline", prompt: "consent", login_hint: loginHint }),

    async finishMailbox(code, consent, scope) {
      const tokens = await exchange(code, consent.codeVerifier);
      // The user can untick the scope on Google's consent screen.
      if (!tokens.scope?.split(" ").includes(scope)) throw new OAuthError("scope_not_granted");
      if (!tokens.refresh_token) throw new OAuthError("no_refresh_token");
      return { refreshToken: tokens.refresh_token };
    },

    async revoke(refreshToken) {
      await createAuthClient(o)
        .revokeToken(refreshToken)
        .catch(() => {});
    },
  };
}

function readClaims(idToken: string | null | undefined): unknown {
  try {
    return JSON.parse(Buffer.from(idToken?.split(".")[1] ?? "", "base64url").toString());
  } catch {
    return undefined;
  }
}
