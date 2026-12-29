import type { GmailClient, GoogleWebAuth } from "@eei/connectors";
import type { Db, User } from "@eei/db";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { ApiConfig } from "./config.js";
import { ApiError, forbidden } from "./errors.js";

export interface ApiDeps {
  db: Db;
  config: Pick<ApiConfig, "masterKey" | "webOrigin" | "gmailActions" | "models">;
  google: GoogleWebAuth;
  clientFor(refreshToken: string): Pick<GmailClient, "getProfile">;
  log(entry: RequestLog): void;
}

/** The route's pattern, never the address asked for: that can hold IDs and codes. */
export interface RequestLog {
  method: string;
  route: string;
  status: number;
  ms: number;
  code?: string;
}

export type Routes = (app: FastifyInstance, deps: ApiDeps) => void;

declare module "fastify" {
  interface FastifyRequest {
    user: User | null;
    logCode: string | null;
  }
}

export function requireUser(request: FastifyRequest): User {
  if (!request.user) throw new ApiError(401, "signed_out");
  return request.user;
}

/** Admins manage people and settings. They see numbers about others' mail, never its content. */
export function requireAdmin(request: FastifyRequest): User {
  const user = requireUser(request);
  if (user.role === "member") throw forbidden();
  return user;
}
