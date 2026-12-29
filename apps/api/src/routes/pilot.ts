import { CategorySchema, type Priority } from "@eei/core";
import { getMessage, nextToLabel, pilotResult, saveLabel, withOrg, withUser } from "@eei/db";
import { z } from "zod";
import { requireAdmin, requireUser, type Routes } from "../context.js";
import { ApiError, notFound, parse } from "../errors.js";

const Count = z.number().int().min(0).max(1000);
const LabelSchema = z.object({
  category: CategorySchema,
  priority: z.number().int().min(1).max(4).transform((value) => value as Priority),
  needsReply: z.boolean(),
  missedDirect: Count,
  missedOther: Count,
  hiddenWrongly: Count,
});

export const pilotRoutes: Routes = (app, { db }) => {
  app.get("/api/pilot/next", async (request) => {
    const user = requireUser(request);
    return withUser(db, user, async (tx) => {
      const id = await nextToLabel(tx);
      return { message: id && (await getMessage(tx, id)) };
    });
  });

  app.put("/api/messages/:id/label", async (request) => {
    const user = requireUser(request);
    const { id } = parse(z.object({ id: z.uuid() }), request.params);
    const label = parse(LabelSchema, request.body);
    await withUser(db, user, async (tx) => {
      const message = await getMessage(tx, id);
      if (message?.summary == null) throw notFound();
      if (!(await saveLabel(tx, message, label))) throw new ApiError(400, "invalid_input");
    });
    return { ok: true };
  });

  app.get("/api/org/pilot", async (request) => {
    const { orgId } = requireAdmin(request);
    return { result: await withOrg(db, orgId, pilotResult) };
  });
};
