"use client";
import Link from "next/link";
import { useState } from "react";
import { Reader } from "../components/reader";
import { Failure, Loading, Sealed } from "../components/ui";
import { api, type Mailbox, type Message } from "../lib/api";
import { useMe } from "../components/shell";
import { categoryList, PRIORITY_NAMES, when } from "../lib/format";
import { useAction, useData } from "../lib/hooks";

type PageOf = { messages: Message[]; next: string | null };

export default function Inbox() {
  const { categories } = useMe();
  const { data: boxes } = useData<{ mailboxes: Mailbox[] }>("/mailboxes");
  const [filter, setFilter] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<string>();
  const query = new URLSearchParams(Object.entries(filter).filter(([, value]) => value)).toString();
  const path = `/messages?${query}`;
  const { data, error, setData } = useData<PageOf>(path);
  const more = useAction();
  const set = (key: string) => (e: { target: { value: string } }) => setFilter({ ...filter, [key]: e.target.value });

  const loadMore = async () => {
    if (!data?.next) return;
    const page = await api<PageOf>(`${path}&after=${data.next}`);
    setData({ messages: [...data.messages, ...page.messages], next: page.next });
  };
  const mailbox = (id: string) => boxes?.mailboxes.find((box) => box.mailboxId === id);
  const isEmpty = data?.messages.length === 0;

  return (
    <div className="inbox">
      <section className="list" aria-label="Messages">
        <div className="filters">
          {(boxes?.mailboxes.length ?? 0) > 1 && (
            <select aria-label="Mailbox" value={filter.mailboxId ?? ""} onChange={set("mailboxId")}>
              <option value="">All mailboxes</option>
              {boxes?.mailboxes.map((box) => <option key={box.mailboxId} value={box.mailboxId}>{box.email}</option>)}
            </select>
          )}
          <select aria-label="Priority" value={filter.priority ?? ""} onChange={set("priority")}>
            <option value="">Any priority</option>
            {Object.entries(PRIORITY_NAMES).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
          </select>
          <select aria-label="Category" value={filter.category ?? ""} onChange={set("category")}>
            <option value="">Any category</option>
            {categoryList(categories).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
          </select>
          <select aria-label="Reply" value={filter.needsReply ?? ""} onChange={set("needsReply")}>
            <option value="">With or without reply</option>
            <option value="true">Needs a reply</option>
            <option value="false">No reply needed</option>
          </select>
        </div>
        {error && <div className="pad"><Failure code={error} /></div>}
        {!data && !error && <div className="pad"><Loading /></div>}
        {isEmpty && (
          <p className="pad">
            {query ? "No message matches these filters." : boxes?.mailboxes.length === 0 ? (
              <>No mailbox is connected yet. <Link href="/mailboxes">Connect your mailbox</Link> to see your mail here.</>
            ) : "No mail has arrived yet. New messages appear here a few minutes after they reach Gmail."}
          </p>
        )}
        <ul>
          {data?.messages.map((m) => (
            <li key={m.id}>
              <button className="letter" aria-current={m.id === selected ? "true" : undefined} onClick={() => setSelected(m.id)}>
                <span className="letter-top">
                  <span>{m.from ? <><Sealed text={m.from.display} /> {m.from.domain}</> : "Unknown sender"}</span>
                  <time dateTime={m.at}>{when(m.at)}</time>
                </span>
                <strong>{m.subject === null ? "Not processed" : m.subject ? <Sealed text={m.subject} /> : "No subject"}</strong>
                <span className="about">
                  {m.priority === 1 && <span className="urgent">Today: </span>}
                  {m.summary ? <Sealed text={m.summary} /> : <span className="quiet">{m.status === "needs_review" ? "Read this one in Gmail." : "Not analyzed yet"}</span>}
                </span>
              </button>
            </li>
          ))}
        </ul>
        {data?.next && (
          <div className="pad">
            <button className="plain" disabled={more.busy} onClick={() => void more.run(loadMore)}>Show older messages</button>
            <Failure code={more.error} />
          </div>
        )}
      </section>
      <section className="reader" aria-label="Message">
        {selected ? (
          <Reader key={selected} id={selected} emailOf={(id) => mailbox(id)?.email} onBack={() => setSelected(undefined)} />
        ) : (
          <p className="quiet">Choose a message to read it.</p>
        )}
      </section>
    </div>
  );
}
