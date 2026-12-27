"use client";
import type { OrgSettings } from "@eei/core";
import { type FormEvent, useState } from "react";
import { Check, Failure, Field, Loading, Page } from "../../components/ui";
import { api, type Org } from "../../lib/api";
import { fullTime } from "../../lib/format";
import { useAction, useData } from "../../lib/hooks";

function SettingsForm({ initial }: { initial: OrgSettings }) {
  const [settings, setSettings] = useState(initial);
  const action = useAction();
  const save = (e: FormEvent) => {
    e.preventDefault();
    void action.run(() => api("/org/settings", "PUT", settings), "Settings saved.");
  };
  return (
    <form className="stack" onSubmit={save}>
      <Check label="Label mail in Gmail" hint="By category, priority and whether a reply is needed" checked={settings.labels} onChange={(labels) => setSettings({ ...settings, labels })} />
      <Field label="Labels appear under"><input required maxLength={40} pattern="[^\/]+" value={settings.labelPrefix} onChange={(e) => setSettings({ ...settings, labelPrefix: e.target.value })} /></Field>
      <Check label="Draft replies" hint="Drafts wait in Gmail for the owner. Nothing is ever sent." checked={settings.drafts} onChange={(drafts) => setSettings({ ...settings, drafts })} />
      <Field label="Keep hidden values for this many days" hint="Counted from the last message of a conversation. After that they cannot be revealed any more.">
        <input type="number" required min={1} max={3650} value={settings.vaultRetentionDays} onChange={(e) => setSettings({ ...settings, vaultRetentionDays: Number(e.target.value) })} />
      </Field>
      <button disabled={action.busy}>Save settings</button>
      {action.done && <p className="done" role="status">{action.done}</p>}
      <Failure code={action.error} />
    </form>
  );
}

export default function Settings() {
  const { data, error } = useData<Org>("/org");
  return (
    <Page title="Settings" intro="These apply to every mailbox of the organization.">
      <Failure code={error} />
      {!data && !error && <Loading />}
      {data && <SettingsForm initial={data.settings} />}
      {data && (
        <section className="entry" style={{ justifyItems: "stretch" }}>
          <h2>State of all mailboxes</h2>
          {data.mailboxes.length === 0 ? <p>No mailbox is connected yet.</p> : (
            <div className="scroll"><table>
              <thead><tr><th>Mailbox</th><th>Owner</th><th>Last checked</th><th className="number">Processed</th><th className="number">Not processed</th><th className="number">Waiting</th></tr></thead>
              <tbody>{data.mailboxes.map((box) => (
                <tr key={box.mailboxId}>
                  <td>{box.email}{box.status !== "active" && <small className="urgent">Has to be connected again</small>}</td>
                  <td>{box.ownerEmail ?? "Nobody yet"}</td>
                  <td>{box.lastSyncedAt ? fullTime(box.lastSyncedAt) : "Never"}</td>
                  <td className="number">{box.messages - box.needsReview}</td><td className="number">{box.needsReview}</td><td className="number">{box.pending}</td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </section>
      )}
    </Page>
  );
}
