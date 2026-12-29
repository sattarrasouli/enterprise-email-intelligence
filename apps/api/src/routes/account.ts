import { Readable } from "node:stream";
import { exportMessages, getDataKey, getOrgSettings, listMailboxes, listOwnedMailboxes, type User, withOrg, withUser, writeAudit } from "@eei/db";
import { z } from "zod";
import { endSession } from "../auth.js";
import { type ApiDeps, requireUser, type Routes } from "../context.js";
import { ApiError, parse } from "../errors.js";
import { revealMessage } from "../real-values.js";
import { removeUser } from "../removal.js";

const EXPORT_PAGE = 200;

export const accountRoutes: Routes = (app, deps) => {
  app.get("/api/me", async (request) => {
    const { orgId, userId, email, role } = requireUser(request);
    const { categories } = await withOrg(deps.db, orgId, getOrgSettings);
    return { userId, email, role, categories: categories.map(({ id, name }) => ({ id, name })) };
  });

  /** Everything held about the person, with real values, as one JSON object per line. */
  app.get("/api/me/export", async (request, reply) => {
    const user = requireUser(request);
    await withUser(deps.db, user, (tx) =>
      writeAudit(tx, { action: "user.exported", subjectId: user.userId, actorId: user.userId }),
    );
    reply.header("content-type", "application/x-ndjson; charset=utf-8");
    reply.header("content-disposition", 'attachment; filename="email-intelligence-export.ndjson"');
    return reply.send(Readable.from(exportLines(deps, user)));
  });

  /** The address has to be typed in, so that this never happens by one click. */
  app.delete("/api/me", async (request, reply) => {
    const user = requireUser(request);
    const { confirm } = parse(z.object({ confirm: z.string() }), request.body);
    if (confirm.trim().toLowerCase() !== user.email) throw new ApiError(400, "not_confirmed");
    await removeUser(deps, user, user.userId);
    endSession(deps, reply);
    return { ok: true };
  });
};

async function* exportLines(deps: ApiDeps, user: User): AsyncGenerator<string> {
  const line = (value: object) => `${JSON.stringify(value)}\n`;
  const { userId, email, role } = user;
  yield line({ type: "user", userId, email, role });
  const mailboxIds = await withUser(deps.db, user, async (tx) =>
    // Not the mailboxes others share with them.
    (await listOwnedMailboxes(tx, userId)).map((box) => box.mailboxId),
  );
  const boxes = await withUser(deps.db, user, listMailboxes);
  for (const box of boxes) if (mailboxIds.includes(box.mailboxId)) yield line({ type: "mailbox", ...box });

  let afterId: string | undefined;
  for (;;) {
    const page = await withUser(deps.db, user, async (tx) => {
      const dataKey = await getDataKey(tx, deps.config.masterKey);
      const rows = await exportMessages(tx, { mailboxIds, afterId, limit: EXPORT_PAGE });
      const lines: string[] = [];
      for (const row of rows) lines.push(line({ type: "message", ...row, ...(await revealMessage(tx, row, dataKey)) }));
      return { lines, lastId: rows.at(-1)?.id };
    });
    yield* page.lines;
    if (page.lines.length < EXPORT_PAGE) return;
    afterId = page.lastId;
  }
}
