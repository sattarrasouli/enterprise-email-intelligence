import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { type Consent, GMAIL_MODIFY_SCOPE, GMAIL_SCOPE, OAuthError } from "@eei/connectors";
import {
  createSession, deleteSession, findMailbox, findSession, getDataKey, signInUser, upsertMailbox, type User, withOrg,
} from "@eei/db";
import { openSecret, sealSecret } from "@eei/pii";
import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { type ApiDeps, requireUser, type Routes } from "./context.js";
import { ApiError, toResponse } from "./errors.js";

const SESSION_COOKIE = "eei_session";
const FLOW_COOKIE = "eei_flow";
const SESSION_MS = 7 * 24 * 3_600_000;
const FLOW_MS = 10 * 60_000;
const FLOW_CONTEXT = "api:oauth-flow";

const FlowSchema = z.object({
  state: z.string(),
  codeVerifier: z.string(),
  nonce: z.string(),
  /** Set when a signed-in person connects a mailbox. */
  userId: z.uuid().optional(),
  expiresAt: z.number(),
});
type Flow = z.infer<typeof FlowSchema>;

const CallbackSchema = z.object({ state: z.string(), code: z.string().optional(), error: z.string().optional() });

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export async function loadUser({ db }: ApiDeps, request: FastifyRequest): Promise<User | null> {
  const token = request.cookies[SESSION_COOKIE];
  return token ? findSession(db, hashToken(token)) : null;
}

const cookieOptions = (deps: ApiDeps) => ({
  path: "/",
  httpOnly: true,
  // Lax, not Strict: the return from Google is a navigation from another site.
  sameSite: "lax" as const,
  secure: deps.config.webOrigin.startsWith("https:"),
});

export function endSession(deps: ApiDeps, reply: FastifyReply): void {
  reply.clearCookie(SESSION_COOKIE, cookieOptions(deps));
}

export const authRoutes: Routes = (app, deps) => {
  const { db, google, config } = deps;
  const scope = config.gmailActions ? GMAIL_MODIFY_SCOPE : GMAIL_SCOPE;

  function sendToGoogle(reply: FastifyReply, consent: Consent & { url: string }, userId?: string) {
    const { state, codeVerifier, nonce, url } = consent;
    const flow: Flow = { state, codeVerifier, nonce, ...(userId && { userId }), expiresAt: Date.now() + FLOW_MS };
    reply.setCookie(FLOW_COOKIE, sealSecret(JSON.stringify(flow), config.masterKey, FLOW_CONTEXT), {
      ...cookieOptions(deps),
      maxAge: FLOW_MS / 1000,
    });
    return reply.redirect(url);
  }

  function readFlow(request: FastifyRequest, state: string): Flow {
    let flow: Flow;
    try {
      flow = FlowSchema.parse(
        JSON.parse(openSecret(request.cookies[FLOW_COOKIE] ?? "", config.masterKey, FLOW_CONTEXT)),
      );
    } catch {
      throw new ApiError(400, "sign_in_expired");
    }
    const [given, expected] = [state, flow.state].map((s) => createHash("sha256").update(s).digest());
    if (!timingSafeEqual(given!, expected!) || flow.expiresAt < Date.now()) throw new ApiError(400, "sign_in_expired");
    return flow;
  }

  app.get("/api/auth/login", async (_request, reply) => sendToGoogle(reply, await google.startSignIn()));

  app.get("/api/mailboxes/connect", async (request, reply) => {
    const user = requireUser(request);
    return sendToGoogle(reply, await google.startMailbox(scope, user.email), user.userId);
  });

  // The one address registered with Google. The browser shows this answer, so failures lead back to a page.
  app.get("/api/auth/callback", async (request, reply) => {
    reply.clearCookie(FLOW_COOKIE, cookieOptions(deps));
    let page = "/";
    try {
      const query = CallbackSchema.parse(request.query);
      const flow = readFlow(request, query.state);
      if (flow.userId) page = "/mailboxes";
      if (!query.code) throw new ApiError(400, query.error === "access_denied" ? "access_denied" : "google_failed");
      if (flow.userId) {
        const user = requireUser(request);
        // Somebody else has signed in to this browser in the meantime.
        if (user.userId !== flow.userId) throw new ApiError(400, "sign_in_expired");
        await connectMailbox(user, query.code, flow);
        return reply.redirect(`${config.webOrigin}/mailboxes?connected=1`);
      }
      await signIn(reply, query.code, flow);
      return reply.redirect(`${config.webOrigin}/`);
    } catch (error) {
      const { code, logCode } = toResponse(error);
      request.logCode = logCode;
      const shown = error instanceof OAuthError ? error.code : code;
      return reply.redirect(`${config.webOrigin}${page}?error=${encodeURIComponent(shown)}`);
    }
  });

  async function signIn(reply: FastifyReply, code: string, flow: Flow): Promise<void> {
    const user = await signInUser(db, await google.finishSignIn(code, flow));
    if (!user) throw new ApiError(403, "not_invited");
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + SESSION_MS);
    await createSession(db, { orgId: user.orgId, userId: user.userId, tokenHash: hashToken(token), expiresAt });
    reply.setCookie(SESSION_COOKIE, token, { ...cookieOptions(deps), expires: expiresAt });
  }

  async function connectMailbox(user: User, code: string, flow: Flow): Promise<void> {
    const { refreshToken } = await google.finishMailbox(code, flow, scope);
    const profile = await deps.clientFor(refreshToken).getProfile();
    const email = z.string().trim().toLowerCase().pipe(z.email()).parse(profile.email);
    await withOrg(db, user.orgId, async (tx) => {
      const existing = await findMailbox(tx, { email });
      // Its owner can share it.
      if (existing?.ownerId && existing.ownerId !== user.userId) throw new ApiError(409, "mailbox_taken");
      await upsertMailbox(
        tx,
        { email, refreshToken, historyId: profile.historyId, canModify: config.gmailActions, ownerId: user.userId },
        await getDataKey(tx, config.masterKey),
      );
    });
  }

  app.post("/api/auth/logout", async (request, reply) => {
    const token = request.cookies[SESSION_COOKIE];
    if (token) await deleteSession(db, hashToken(token));
    endSession(deps, reply);
    return { ok: true };
  });
};
