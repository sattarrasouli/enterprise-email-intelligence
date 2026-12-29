import { afterEach, describe, expect, it } from "vitest";
import { type FakeReply, startFakeGoogle } from "./fake-google.js";
import { GMAIL_MODIFY_SCOPE, GMAIL_SCOPE } from "./oauth.js";
import { createGoogleWebAuth } from "./oauth-web.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((close) => close()));
});
async function setup(reply: () => FakeReply) {
  const google = await startFakeGoogle({ "/token": reply, "/revoke": () => ({ status: 500, body: {} }) });
  cleanups.push(google.close);
  const redirectUri = "https://mail.acme.example/api/auth/callback";
  return { google, auth: createGoogleWebAuth({ clientId: "c", clientSecret: "s", redirectUri, oauthRootUrl: google.url }) };
}
const claims = {
  iss: "https://accounts.google.com", aud: "c", exp: Date.now() / 1000 + 60, sub: "1", email: "ada@acme.example", email_verified: true,
};
const idToken = (body: object) => `x.${Buffer.from(JSON.stringify(body)).toString("base64url")}.x`;

describe("createGoogleWebAuth", () => {
  it("signs in with only the address, bound to this browser", async () => {
    let nonce = "";
    const { google, auth } = await setup(() => ({ body: { id_token: idToken({ ...claims, nonce }) } }));
    const consent = await auth.startSignIn();
    ({ nonce } = consent);
    const url = new URL(consent.url);
    expect(url.searchParams.get("scope")).toBe("openid email");
    expect(url.searchParams.get("nonce")).toBe(nonce);
    expect(url.searchParams.get("state")).toBe(consent.state);
    expect(await auth.finishSignIn("code", consent)).toEqual({ sub: "1", email: "ada@acme.example" });
    expect(new URLSearchParams(google.to("/token")[0]!.body).get("code_verifier")).toBe(consent.codeVerifier);
  });

  it.each([
    ["another client", { aud: "other" }],
    ["another sign-in", { nonce: "other" }],
    ["an expired token", { exp: 1 }],
    ["an unverified address", { email_verified: false }],
    ["another issuer", { iss: "https://evil.example" }],
  ])("refuses a token for %s", async (_name, change) => {
    const { auth } = await setup(() => ({ body: { id_token: idToken({ ...claims, nonce: "n", ...change }) } }));
    const consent = { state: "s", codeVerifier: "v", nonce: "n" };
    await expect(auth.finishSignIn("code", consent)).rejects.toMatchObject({ code: "exchange_failed" });
  });

  it("asks for offline access to a mailbox and checks what was granted", async () => {
    const { auth } = await setup(() => ({ body: { refresh_token: "r", scope: GMAIL_SCOPE } }));
    const consent = await auth.startMailbox(GMAIL_SCOPE, "ada@acme.example");
    expect(Object.fromEntries(new URL(consent.url).searchParams)).toMatchObject({ access_type: "offline", prompt: "consent" });
    expect(new URL(consent.url).searchParams.has("nonce")).toBe(false);
    expect(await auth.finishMailbox("code", consent, GMAIL_SCOPE)).toEqual({ refreshToken: "r" });
    await expect(auth.finishMailbox("code", consent, GMAIL_MODIFY_SCOPE)).rejects.toMatchObject({ code: "scope_not_granted" });
  });

  it("does not fail when revoking does", async () => {
    const { google, auth } = await setup(() => ({ body: {} }));
    await auth.revoke("r");
    expect(google.to("/revoke")).toHaveLength(1);
  });
});
