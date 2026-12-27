"use client";
import { type FormEvent, useState } from "react";
import { Check, Failure, Field, Loading, Page } from "../../components/ui";
import { api, type Mailbox } from "../../lib/api";
import { fullTime } from "../../lib/format";
import { useAction, useData } from "../../lib/hooks";

type Grants = { people: { userId: string; email: string }[] };

function Sharing({ mailboxId }: { mailboxId: string }) {
  const path = `/mailboxes/${mailboxId}/grants`;
  const { data, error, setData } = useData<Grants>(path);
  const [email, setEmail] = useState("");
  const action = useAction();
  const share = (e: FormEvent) => {
    e.preventDefault();
    void action.run(async () => {
      setData(await api<Grants>(path, "POST", { email }));
      setEmail("");
    });
  };
  return (
    <div className="stack">
      {data?.people.length ? (
        <ul className="plain-list">
          {data.people.map((p) => (
            <li key={p.userId}>{p.email} <button className="link" disabled={action.busy} onClick={() => void action.run(async () => setData(await api<Grants>(`${path}/${p.userId}`, "DELETE")))}>Stop sharing</button></li>
          ))}
        </ul>
      ) : data && <p className="quiet">Only you can see this mailbox.</p>}
      <form className="row" onSubmit={share}>
        <Field label="Share with a colleague"><input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@company.com" /></Field>
        <button className="plain" disabled={action.busy}>Share mailbox</button>
      </form>
      <small>They can read its mail and reveal personal data, and nothing else.</small>
      <Failure code={error ?? action.error} />
    </div>
  );
}

function MailboxEntry({ box, onChange }: { box: Mailbox; onChange(): Promise<void> }) {
  const [settings, setSettings] = useState(box.settings);
  const [confirming, setConfirming] = useState(false);
  const action = useAction();
  const zones = Intl.supportedValuesOf("timeZone");
  const save = (e: FormEvent) => {
    e.preventDefault();
    void action.run(() => api(`/mailboxes/${box.mailboxId}/settings`, "PUT", settings), "Settings saved.");
  };
  const remove = () => action.run(async () => {
    await api(`/mailboxes/${box.mailboxId}`, "DELETE");
    await onChange();
  });
  return (
    <section className="entry">
      <div>
        <h2>{box.email}</h2>
        <p className={box.status === "active" ? "quiet" : "failure"}>
          {box.status !== "active" ? "Google has ended access. Connect this mailbox again to continue." : box.lastSyncedAt ? `Last checked ${fullTime(box.lastSyncedAt)}` : "Waiting for the first check"}
        </p>
        {!box.isOwner && <p className="quiet">Shared with you</p>}
        {box.isOwner && !box.canModify && <p className="quiet">Read only: no labels, drafts or digests are put into Gmail.</p>}
      </div>
      {box.isOwner && (
        <>
          <form className="stack" onSubmit={save}>
            <Check label="Write a morning digest" checked={settings.digest} onChange={(digest) => setSettings({ ...settings, digest })} />
            <div className="row">
              <Field label="Time"><input type="time" required value={settings.digestTime} onChange={(e) => setSettings({ ...settings, digestTime: e.target.value })} /></Field>
              <Field label="Time zone"><select value={settings.timeZone} onChange={(e) => setSettings({ ...settings, timeZone: e.target.value })}>
                {(zones.includes(settings.timeZone) ? zones : [settings.timeZone, ...zones]).map((zone) => <option key={zone}>{zone}</option>)}
              </select></Field>
              <Field label="Language"><select value={settings.language} onChange={(e) => setSettings({ ...settings, language: e.target.value as "en" | "it" })}>
                <option value="en">English</option><option value="it">Italian</option>
              </select></Field>
              <button disabled={action.busy}>Save settings</button>
            </div>
          </form>
          <Sharing mailboxId={box.mailboxId} />
          {confirming ? (
            <div className="stack">
              <p>This deletes every summary, digest and hidden value of {box.email} here. Mail in Gmail stays as it is.</p>
              <div className="row">
                <button className="danger" disabled={action.busy} onClick={() => void remove()}>Disconnect and delete</button>
                <button className="plain" onClick={() => setConfirming(false)}>Keep mailbox</button>
              </div>
            </div>
          ) : <button className="danger" onClick={() => setConfirming(true)}>Disconnect mailbox</button>}
          {action.done && <p className="done" role="status">{action.done}</p>}
          <Failure code={action.error} />
        </>
      )}
    </section>
  );
}

export default function Mailboxes() {
  const { data, error, reload } = useData<{ mailboxes: Mailbox[] }>("/mailboxes");
  return (
    <Page title="Mailboxes" intro="Connecting opens Google, where you allow access. The text of your mail is never stored with its personal data in the open.">
      <div><a className="button" href="/api/mailboxes/connect">Connect a mailbox</a></div>
      <Failure code={error} />
      {!data && !error && <Loading />}
      {data?.mailboxes.map((box) => <MailboxEntry key={box.mailboxId} box={box} onChange={reload} />)}
    </Page>
  );
}
