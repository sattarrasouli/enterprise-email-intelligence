import { CategorySchema } from "@eei/core";
import { findDigest, getDataKey, getMessage, listDigests, listMessages, openDigest, withUser, writeAudit } from "@eei/db";
import { rehydrate } from "@eei/pii";
import { z } from "zod";
import { requireUser, type Routes } from "../context.js";
import { ApiError, notFound, parse } from "../errors.js";
import { revealMessage } from "../real-values.js";

const PAGE = 50;
const Id = z.object({ id: z.uuid() });
const Offset = z.coerce.number().int().min(0).max(1_000_000).default(0);

const CursorSchema = z
  .string()
  .regex(/^\d{1,15}_[0-9a-f-]{36}$/)
  .transform((value) => {
    const [ms = "", id = ""] = value.split("_");
    return { at: new Date(Number(ms)), id };
  })
  .pipe(z.object({ at: z.date(), id: z.uuid() }));

const ListQuery = z.object({
  mailboxId: z.uuid().optional(),
  category: CategorySchema.optional(),
  priority: z.coerce.number().int().min(1).max(4).optional(),
  needsReply: z.enum(["true", "false"]).transform((v) => v === "true").optional(),
  after: CursorSchema.optional(),
});

export const messageRoutes: Routes = (app, deps) => {
  const { db, config } = deps;

  app.get("/api/messages", async (request) => {
    const user = requireUser(request);
    const filter = parse(ListQuery, request.query);
    const rows = await withUser(db, user, (tx) => listMessages(tx, { ...filter, limit: PAGE + 1 }));
    const messages = rows.slice(0, PAGE);
    const last = messages.at(-1);
    return { messages, next: rows.length > PAGE && last ? `${last.at.getTime()}_${last.id}` : null };
  });

  app.get("/api/messages/:id", async (request) => {
    const user = requireUser(request);
    const { id } = parse(Id, request.params);
    const message = await withUser(db, user, (tx) => getMessage(tx, id));
    if (!message) throw notFound();
    return { message };
  });

  /** POST, because it leaves a trace: every reveal is in the audit log before anything is shown. */
  app.post("/api/messages/:id/reveal", async (request) => {
    const user = requireUser(request);
    const { id } = parse(Id, request.params);
    return withUser(db, user, async (tx) => {
      const message = await getMessage(tx, id);
      if (!message) throw notFound();
      const revealed = await revealMessage(tx, message, await getDataKey(tx, config.masterKey));
      await writeAudit(tx, { action: "message.revealed", subjectId: id, actorId: user.userId });
      return { revealed };
    });
  });

  app.get("/api/digests", async (request) => {
    const user = requireUser(request);
    const { offset, mailboxId } = parse(z.object({ offset: Offset, mailboxId: z.uuid().optional() }), request.query);
    return { digests: await withUser(db, user, (tx) => listDigests(tx, { mailboxId, offset, limit: PAGE })) };
  });

  const digestRoute = (reveal: boolean) => async (request: Parameters<typeof requireUser>[0]) => {
    const user = requireUser(request);
    const { id } = parse(Id, request.params);
    return withUser(db, user, async (tx) => {
      const found = await findDigest(tx, id);
      const opened = found && (await openDigest(tx, found.mailboxId, found.day, await getDataKey(tx, config.masterKey)));
      if (!opened) throw notFound();
      const { digest, tokens } = opened;
      if (reveal && !tokens) throw new ApiError(410, "expired");
      const show = (text: string) => (reveal && tokens ? rehydrate(text, tokens) : text);
      if (reveal) await writeAudit(tx, { action: "digest.revealed", subjectId: id, actorId: user.userId });
      return {
        digest: {
          id: digest.id,
          day: digest.day,
          overview: digest.overview === null ? null : show(digest.overview),
          items: digest.items.map((item) => ({ ...item, summary: show(item.summary) })),
        },
      };
    });
  };
  app.get("/api/digests/:id", digestRoute(false));
  app.post("/api/digests/:id/reveal", digestRoute(true));
};
