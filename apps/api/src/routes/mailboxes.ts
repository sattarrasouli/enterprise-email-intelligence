import { MailboxSettingsSchema } from "@eei/core";
import {
  addGrant, findMailbox, listGrants, listMailboxes, type MailboxSummary, type OrgTx, removeGrant, saveMailboxSettings,
  type User, withUser, writeAudit,
} from "@eei/db";
import { z } from "zod";
import { requireUser, type Routes } from "../context.js";
import { forbidden, notFound, parse } from "../errors.js";
import { removeMailbox } from "../removal.js";

const Params = z.object({ mailboxId: z.uuid() });
const GrantParams = Params.extend({ userId: z.uuid() });

/** People a mailbox is shared with may read it, not manage it. */
async function ownMailbox(tx: OrgTx, user: User, mailboxId: string): Promise<MailboxSummary> {
  const mailbox = await findMailbox(tx, { id: mailboxId });
  if (!mailbox) throw notFound();
  if (mailbox.ownerId !== user.userId) throw forbidden();
  return mailbox;
}

export const mailboxRoutes: Routes = (app, deps) => {
  const { db } = deps;

  app.get("/api/mailboxes", async (request) => {
    const user = requireUser(request);
    const boxes = await withUser(db, user, listMailboxes);
    return { mailboxes: boxes.map(({ ownerId, ...box }) => ({ ...box, isOwner: ownerId === user.userId })) };
  });

  app.put("/api/mailboxes/:mailboxId/settings", async (request) => {
    const user = requireUser(request);
    const { mailboxId } = parse(Params, request.params);
    const settings = parse(MailboxSettingsSchema, request.body);
    await withUser(db, user, async (tx) => {
      await ownMailbox(tx, user, mailboxId);
      await saveMailboxSettings(tx, mailboxId, settings);
      await writeAudit(tx, { action: "mailbox.settings_changed", subjectId: mailboxId, actorId: user.userId });
    });
    return { settings };
  });

  app.delete("/api/mailboxes/:mailboxId", async (request) => {
    const user = requireUser(request);
    const { mailboxId } = parse(Params, request.params);
    await withUser(db, user, (tx) => ownMailbox(tx, user, mailboxId));
    await removeMailbox(deps, user, mailboxId);
    return { ok: true };
  });

  app.get("/api/mailboxes/:mailboxId/grants", async (request) => {
    const user = requireUser(request);
    const { mailboxId } = parse(Params, request.params);
    return withUser(db, user, async (tx) => {
      await ownMailbox(tx, user, mailboxId);
      return { people: await listGrants(tx, mailboxId) };
    });
  });

  app.post("/api/mailboxes/:mailboxId/grants", async (request) => {
    const user = requireUser(request);
    const { mailboxId } = parse(Params, request.params);
    const { email } = parse(z.object({ email: z.email() }), request.body);
    return withUser(db, user, async (tx) => {
      await ownMailbox(tx, user, mailboxId);
      if (!(await addGrant(tx, mailboxId, email))) throw notFound();
      await writeAudit(tx, { action: "mailbox.shared", subjectId: mailboxId, actorId: user.userId });
      return { people: await listGrants(tx, mailboxId) };
    });
  });

  app.delete("/api/mailboxes/:mailboxId/grants/:userId", async (request) => {
    const user = requireUser(request);
    const { mailboxId, userId } = parse(GrantParams, request.params);
    return withUser(db, user, async (tx) => {
      await ownMailbox(tx, user, mailboxId);
      if (!(await removeGrant(tx, mailboxId, userId))) throw notFound();
      await writeAudit(tx, { action: "mailbox.unshared", subjectId: mailboxId, actorId: user.userId });
      return { people: await listGrants(tx, mailboxId) };
    });
  });
};
