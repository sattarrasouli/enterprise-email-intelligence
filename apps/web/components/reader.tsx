"use client";
import { useState } from "react";
import { api, type MessageDetail, type Revealed } from "../lib/api";
import { categoryName, fullTime, PRIORITY_NAMES } from "../lib/format";
import { useAction, useData } from "../lib/hooks";
import { useMe } from "./shell";
import { Failure, Loading, Sealed } from "./ui";

export function Reader({ id, emailOf, onBack }: { id: string; emailOf(mailboxId: string): string | undefined; onBack(): void }) {
  const { data, error } = useData<{ message: MessageDetail }>(`/messages/${id}`);
  const [revealed, setRevealed] = useState<Revealed>();
  const action = useAction();
  const { categories } = useMe();
  if (error) return <Failure code={error} />;
  if (!data) return <Loading />;

  const m = data.message;
  const email = emailOf(m.mailboxId);
  const gmail = m.threadId && `https://mail.google.com/mail/${email ? `?authuser=${encodeURIComponent(email)}` : ""}#all/${encodeURIComponent(m.threadId)}`;
  const reveal = async () => setRevealed((await api<{ revealed: Revealed }>(`/messages/${id}/reveal`, "POST")).revealed);
  const isSealed = m.status === "sanitized";

  return (
    <article>
      <button className="link back" onClick={onBack}>Back to messages</button>
      <header>
        <h1>{m.subject ? <Sealed text={m.subject} revealed={revealed?.subject} /> : isSealed ? "No subject" : "This message was not processed"}</h1>
        <p className="quiet">
          {m.from && <><Sealed text={m.from.display} revealed={revealed?.from} /> from {m.from.domain}, </>}
          {fullTime(m.at)}
        </p>
      </header>
      {!isSealed && <p>Its personal data could not be hidden safely, so nothing it says was stored{m.category ? ". A model on your own server sorted it" : " or shown to a model"}. Read it in Gmail.</p>}
      <div className="tools">
        {isSealed && (revealed ? (
          <button className="plain" onClick={() => setRevealed(undefined)}>Hide personal data</button>
        ) : (
          <button disabled={action.busy} onClick={() => void action.run(reveal)}>Reveal personal data</button>
        ))}
        {gmail && <a href={gmail} target="_blank" rel="noreferrer">Open in Gmail</a>}
        {isSealed && !revealed && <small>Revealing is recorded in the audit log.</small>}
      </div>
      <Failure code={action.error} />
      {revealed && !revealed.complete && <p className="quiet">This message holds no hidden values, or they have been deleted after the retention time.</p>}
      {m.category && (
        <dl className="facts">
          {m.summary && <><dt>Summary</dt><dd><Sealed text={m.summary} revealed={revealed?.summary} /></dd></>}
          {m.priority && <><dt>Priority</dt><dd className={m.priority === 1 ? "urgent" : undefined}>{PRIORITY_NAMES[m.priority]}</dd></>}
          {m.category && <><dt>Category</dt><dd>{categoryName(m.category, categories)}</dd></>}
          <dt>Reply</dt>
          <dd>{!m.needsReply ? "Not needed" : m.draftStatus === "created" ? "Needed. A draft is waiting in Gmail." : "Needed"}</dd>
          {!!m.actionItems?.length && (
            <><dt>To do</dt><dd><ul>{m.actionItems.map((item, i) => <li key={i}><Sealed text={item} revealed={revealed?.actionItems?.[i]} /></li>)}</ul></dd></>
          )}
          {!!m.deadlines?.length && (
            <><dt>Deadlines</dt><dd><ul>{m.deadlines.map((d, i) => (
              <li key={i}><Sealed text={d.what} revealed={revealed?.deadlines?.[i]?.what} />: <Sealed text={d.when} revealed={revealed?.deadlines?.[i]?.when} /></li>
            ))}</ul></dd></>
          )}
          {m.model && <><dt>Read by</dt><dd>{m.model}</dd></>}
        </dl>
      )}
      {m.text !== null && <div className="body"><Sealed text={m.text} revealed={revealed?.text} /></div>}
    </article>
  );
}
