import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { authRoutes, loadUser } from "./auth.js";
import type { ApiDeps } from "./context.js";
import { ApiError, toResponse } from "./errors.js";
import { accountRoutes } from "./routes/account.js";
import { mailboxRoutes } from "./routes/mailboxes.js";
import { messageRoutes } from "./routes/messages.js";
import { orgRoutes } from "./routes/org.js";
import { pilotRoutes } from "./routes/pilot.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export async function buildApp(deps: ApiDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, bodyLimit: 256 * 1024 });
  await app.register(cookie);
  app.decorateRequest("user", null);
  app.decorateRequest("logCode", null);

  app.setErrorHandler((error, request, reply) => {
    const { status, code, logCode } = toResponse(error);
    request.logCode = logCode;
    return reply.status(status).send({ error: code });
  });
  app.setNotFoundHandler((_request, reply) => reply.status(404).send({ error: "not_found" }));

  app.addHook("onRequest", async (request, reply) => {
    reply.headers({
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    });
    // Together with SameSite cookies: another site cannot make a signed-in browser change anything.
    if (!SAFE_METHODS.has(request.method) && request.headers.origin !== deps.config.webOrigin) {
      throw new ApiError(403, "bad_origin");
    }
    request.user = await loadUser(deps, request);
  });
  app.addHook("onResponse", async (request, reply) => {
    deps.log({
      method: request.method,
      route: request.routeOptions.url ?? "unknown",
      status: reply.statusCode,
      ms: Math.round(reply.elapsedTime),
      ...(request.logCode !== null && { code: request.logCode }),
    });
  });

  app.get("/api/health", async () => ({ ok: true }));
  for (const routes of [authRoutes, accountRoutes, mailboxRoutes, messageRoutes, orgRoutes, pilotRoutes]) routes(app, deps);
  return app;
}
