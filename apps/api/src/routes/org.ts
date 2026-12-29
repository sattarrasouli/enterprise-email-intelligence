import { OrgSettingsSchema } from "@eei/core";
import {
  addUser, getOrgSettings, getUser, hasOtherOwner, listAudit, listUsers, mailboxHealth, modelUsage, type Role, ROLES,
  saveOrgSettings, setRole, type User, withOrg, writeAudit,
} from "@eei/db";
import { z } from "zod";
import { requireAdmin, type Routes } from "../context.js";
import { ApiError, forbidden, notFound, parse } from "../errors.js";
import { removeUser } from "../removal.js";

const AUDIT_PAGE = 100;
const DAY_MS = 24 * 3_600_000;
const UserParams = z.object({ userId: z.uuid() });

/** Only owners decide who is an owner. */
function checkRoleChange(actor: User, from: Role | null, to: Role | null): void {
  if (actor.role !== "owner" && (from === "owner" || to === "owner")) throw forbidden();
}

export const orgRoutes: Routes = (app, deps) => {
  const { db, config } = deps;

  app.get("/api/org", async (request) => {
    const { orgId } = requireAdmin(request);
    return withOrg(db, orgId, async (tx) => ({
      settings: await getOrgSettings(tx),
      people: await listUsers(tx),
      mailboxes: await mailboxHealth(tx),
      models: config.models,
    }));
  });

  app.put("/api/org/settings", async (request) => {
    const { orgId, userId } = requireAdmin(request);
    const settings = parse(OrgSettingsSchema, request.body);
    for (const id of Object.values(settings.models)) {
      if (id !== null && !config.models.choices.includes(id)) throw new ApiError(400, "invalid_input");
    }
    await withOrg(db, orgId, async (tx) => {
      await saveOrgSettings(tx, settings);
      await writeAudit(tx, { action: "org.settings_changed", subjectId: orgId, actorId: userId });
    });
    return { settings };
  });

  /** Nothing is sent: the invited person signs in with this Google address. */
  app.post("/api/org/people", async (request) => {
    const actor = requireAdmin(request);
    const { email, role } = parse(z.object({ email: z.email(), role: z.enum(ROLES) }), request.body);
    checkRoleChange(actor, null, role);
    return withOrg(db, actor.orgId, async (tx) => {
      const added = await addUser(tx, { email, role });
      if (!added) throw new ApiError(409, "address_taken");
      await writeAudit(tx, { action: "user.invited", subjectId: added.userId, actorId: actor.userId });
      return { people: await listUsers(tx) };
    });
  });

  app.put("/api/org/people/:userId/role", async (request) => {
    const actor = requireAdmin(request);
    const { userId } = parse(UserParams, request.params);
    const { role } = parse(z.object({ role: z.enum(ROLES) }), request.body);
    return withOrg(db, actor.orgId, async (tx) => {
      const isReplaceable = await hasOtherOwner(tx, userId);
      const user = await getUser(tx, userId);
      if (!user) throw notFound();
      checkRoleChange(actor, user.role, role);
      if (user.role === "owner" && role !== "owner" && !isReplaceable) throw new ApiError(409, "last_owner");
      await setRole(tx, userId, role);
      await writeAudit(tx, { action: "user.role_changed", subjectId: userId, actorId: actor.userId });
      return { people: await listUsers(tx) };
    });
  });

  /** Also deletes their mailboxes and everything about them. */
  app.delete("/api/org/people/:userId", async (request) => {
    const actor = requireAdmin(request);
    const { userId } = parse(UserParams, request.params);
    // Leaving is `DELETE /api/me`, which asks for confirmation.
    if (userId === actor.userId) throw forbidden();
    const user = await withOrg(db, actor.orgId, (tx) => getUser(tx, userId));
    if (!user) throw notFound();
    checkRoleChange(actor, user.role, null);
    await removeUser(deps, actor, userId);
    return { people: await withOrg(db, actor.orgId, listUsers) };
  });

  app.get("/api/org/usage", async (request) => {
    const { orgId } = requireAdmin(request);
    const { days } = parse(z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }), request.query);
    return { usage: await withOrg(db, orgId, (tx) => modelUsage(tx, new Date(Date.now() - days * DAY_MS))) };
  });

  app.get("/api/org/audit", async (request) => {
    const { orgId } = requireAdmin(request);
    const { offset } = parse(z.object({ offset: z.coerce.number().int().min(0).max(1_000_000).default(0) }), request.query);
    return { entries: await withOrg(db, orgId, (tx) => listAudit(tx, { limit: AUDIT_PAGE, offset })) };
  });
};
