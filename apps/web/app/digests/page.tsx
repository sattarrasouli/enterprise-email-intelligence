"use client";
import { useState } from "react";
import { Failure, Loading, Page, Sealed } from "../../components/ui";
import { api, type Digest, type DigestSummary, type Mailbox } from "../../lib/api";
import { day, PRIORITY_NAMES } from "../../lib/format";
import { useAction, useData } from "../../lib/hooks";

function DigestView({ id }: { id: string }) {
  const { data, error } = useData<{ digest: Digest }>(`/digests/${id}`);
  const [real, setReal] = useState<Digest>();
  const action = useAction();
  if (error) return <Failure code={error} />;
  if (!data) return <Loading />;
  const { digest } = data;
  const reveal = async () => setReal((await api<{ digest: Digest }>(`/digests/${id}/reveal`, "POST")).digest);
  return (
    <div className="stack">
      {digest.overview && <p style={{ maxWidth: "65ch" }}><Sealed text={digest.overview} revealed={real?.overview} /></p>}
      {([1, 2, 3, 4] as const).map((priority) => {
        const items = digest.items.map((item, i) => ({ item, real: real?.items[i]?.summary })).filter(({ item }) => item.priority === priority);
        return items.length === 0 ? null : (
          <section key={priority}>
            <h3 className={priority === 1 ? "urgent" : undefined}>{PRIORITY_NAMES[priority]}</h3>
            <ul className="plain-list">
              {items.map(({ item, real }) => (
                <li key={item.messageId}><Sealed text={item.summary} revealed={real} />{item.needsReply && <span className="quiet"> (needs a reply)</span>}</li>
              ))}
            </ul>
          </section>
        );
      })}
      {real ? (
        <button className="plain" onClick={() => setReal(undefined)}>Hide personal data</button>
      ) : (
        <button className="plain" disabled={action.busy} onClick={() => void action.run(reveal)}>Reveal personal data</button>
      )}
      <Failure code={action.error} />
    </div>
  );
}

export default function Digests() {
  const { data, error } = useData<{ digests: DigestSummary[] }>("/digests");
  const { data: boxes } = useData<{ mailboxes: Mailbox[] }>("/mailboxes");
  const [open, setOpen] = useState<string>();
  const emailOf = (id: string) => boxes?.mailboxes.find((box) => box.mailboxId === id)?.email;
  return (
    <Page title="Digests" intro="One overview each morning, written from the summaries of new mail.">
      <Failure code={error} />
      {!data && !error && <Loading />}
      {data?.digests.length === 0 && <p>The first digest is written at the time set for your mailbox, once mail has been analyzed.</p>}
      {data?.digests.map((d) => (
        <section key={d.id} className="entry">
          <div>
            <h2>{day(d.day)}</h2>
            <p className="quiet">{emailOf(d.mailboxId)}: {d.items === 0 ? "no new mail" : `${d.items} ${d.items === 1 ? "message" : "messages"}${d.delivered ? ", put in the inbox" : ""}`}</p>
          </div>
          {d.items > 0 && <button className="link" aria-expanded={open === d.id} onClick={() => setOpen(open === d.id ? undefined : d.id)}>{open === d.id ? "Close" : "Read"}</button>}
          {open === d.id && <DigestView id={d.id} />}
        </section>
      ))}
    </Page>
  );
}
