import type { SanitizedAddress, SanitizedText } from "@eei/core";
import { loadTokens, type OrgTx } from "@eei/db";
import { rehydrate, ThreadTokens } from "@eei/pii";

type MessageTexts = {
  mailboxId: string;
  threadId: string | null;
  from: SanitizedAddress | null;
  subject: SanitizedText | null;
  text: SanitizedText | null;
  summary: SanitizedText | null;
  actionItems: SanitizedText[] | null;
  deadlines: { what: SanitizedText; when: SanitizedText }[] | null;
};

/** Must run under `withUser`: the vault then opens only for people who may see the mailbox. */
export async function revealMessage(tx: OrgTx, message: MessageTexts, dataKey: Buffer) {
  const { mailboxId, threadId } = message;
  const tokens = threadId === null ? new ThreadTokens() : await loadTokens(tx, mailboxId, threadId, dataKey);
  const real = (text: string | null) => (text === null ? null : rehydrate(text, tokens));
  return {
    from: real(message.from?.display ?? null),
    subject: real(message.subject),
    text: real(message.text),
    summary: real(message.summary),
    actionItems: message.actionItems?.map((item) => rehydrate(item, tokens)) ?? null,
    deadlines:
      message.deadlines?.map((d) => ({ what: rehydrate(d.what, tokens), when: rehydrate(d.when, tokens) })) ?? null,
    /** False once the vault entry has expired. */
    complete: tokens.entries().length > 0,
  };
}
