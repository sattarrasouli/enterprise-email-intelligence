import type { Category, Priority } from "@eei/core";
import { and, count, eq, isNull, sql } from "drizzle-orm";
import type { OrgTx } from "./client.js";
import { insights, messages } from "./schema.js";
import { pilotLabels } from "./schema-access.js";

export type PilotLabel = {
  category: Category;
  priority: Priority;
  needsReply: boolean;
  missedDirect: number;
  missedOther: number;
  hiddenWrongly: number;
};

/** Counts the replacements the sanitizer made: `[PERSON_1]`, and `[AGE: 40-49]`, `[CITY in Italy]` or `[HEALTH_INFO]`. */
export function countHidden(text: string): { direct: number; other: number } {
  const all = text.match(/\[[A-Z][A-Z_]*(?:_\d+|(?:: | in )[^\][]{1,60})?\]/g) ?? [];
  const direct = all.filter((found) => /_\d+\]$/.test(found)).length;
  return { direct, other: all.length - direct };
}

/** A random analyzed message that nobody has labelled. Under `withUser`: one the person may see. */
export async function nextToLabel(tx: OrgTx): Promise<string | null> {
  const [row] = await tx
    .select({ id: messages.id })
    .from(messages)
    .innerJoin(insights, eq(insights.messageId, messages.id))
    .leftJoin(pilotLabels, eq(pilotLabels.messageId, messages.id))
    .where(and(eq(insights.status, "ok"), isNull(pilotLabels.messageId)))
    .orderBy(sql`random()`)
    .limit(1);
  return row?.id ?? null;
}

/** False when more is called wrongly hidden than is hidden. */
export async function saveLabel(
  tx: OrgTx,
  message: { id: string; mailboxId: string; subject: string | null; text: string | null },
  label: PilotLabel,
): Promise<boolean> {
  const { direct, other } = countHidden(`${message.subject ?? ""}\n${message.text ?? ""}`);
  if (label.hiddenWrongly > direct + other) return false;
  const values = { ...label, hiddenDirect: direct, hiddenOther: other };
  await tx
    .insert(pilotLabels)
    .values({ messageId: message.id, mailboxId: message.mailboxId, ...values })
    .onConflictDoUpdate({ target: pilotLabels.messageId, set: values });
  return true;
}

/** Shares from 0 to 1; null where there is nothing to measure. */
export type PilotResult = {
  messages: number;
  category: number | null;
  priority: number | null;
  needsReply: number | null;
  directRecall: number | null;
  otherRecall: number | null;
  precision: number | null;
};

/** Totals only, which is all that may leave the company. */
export async function pilotResult(tx: OrgTx): Promise<PilotResult> {
  const share = (condition: ReturnType<typeof sql>) =>
    sql<number | null>`(count(*) filter (where ${condition}))::float8 / nullif(count(*), 0)`;
  const sum = (column: unknown) => sql`sum(${column})::float8`;
  const { hiddenDirect, hiddenOther, missedDirect, missedOther, hiddenWrongly } = pilotLabels;
  const hidden = sql`(${sum(hiddenDirect)} + ${sum(hiddenOther)})`;
  const [row] = await tx
    .select({
      messages: count(),
      category: share(sql`${insights.category} = ${pilotLabels.category}`),
      priority: share(sql`${insights.priority} = ${pilotLabels.priority}`),
      needsReply: share(sql`${insights.needsReply} = ${pilotLabels.needsReply}`),
      directRecall: sql<number | null>`${sum(hiddenDirect)} / nullif(${sum(hiddenDirect)} + ${sum(missedDirect)}, 0)`,
      otherRecall: sql<number | null>`${sum(hiddenOther)} / nullif(${sum(hiddenOther)} + ${sum(missedOther)}, 0)`,
      precision: sql<number | null>`(${hidden} - ${sum(hiddenWrongly)}) / nullif(${hidden}, 0)`,
    })
    .from(pilotLabels)
    .innerJoin(insights, eq(insights.messageId, pilotLabels.messageId));
  if (!row) throw new Error("no result");
  return row;
}
