"use client";
import type { CustomCategory, OrgSettings } from "@eei/core";
import { type FormEvent, useState } from "react";
import { useReloadMe } from "../../components/shell";
import { Check, Failure, Field, Loading, Page } from "../../components/ui";
import { api, type Org } from "../../lib/api";
import { fullTime, newCategoryId } from "../../lib/format";
import { useAction, useData } from "../../lib/hooks";

function Categories({ value, onChange }: { value: CustomCategory[]; onChange(value: CustomCategory[]): void }) {
  const [name, setName] = useState("");
  const set = (id: string, change: Partial<CustomCategory>) => onChange(value.map((c) => (c.id === id ? { ...c, ...change } : c)));
  const add = () => {
    onChange([...value, { id: newCategoryId(name, value.map((c) => c.id)), name: name.trim(), description: "" }]);
    setName("");
  };
  return (
    <fieldset className="stack">
      <legend>Your own categories</legend>
      <p className="quiet">Added to the built-in ones and used for new mail. The model reads the name and the description, so leave personal data out.</p>
      {value.map((c) => (
        <div className="row" key={c.id}>
          <Field label="Name"><input required maxLength={40} pattern="[^\/]+" value={c.name} onChange={(e) => set(c.id, { name: e.target.value })} /></Field>
          <Field label="What belongs here"><input className="wide" maxLength={200} value={c.description} onChange={(e) => set(c.id, { description: e.target.value })} /></Field>
          <button type="button" className="plain" aria-label={`Remove ${c.name}`} onClick={() => onChange(value.filter((other) => other.id !== c.id))}>Remove</button>
        </div>
      ))}
      {value.length < 20 && (
        <div className="row">
          <Field label="New category"><input maxLength={40} value={name} placeholder="Site visits" onChange={(e) => setName(e.target.value)} /></Field>
          <button type="button" className="plain" disabled={!name.trim()} onClick={add}>Add category</button>
        </div>
      )}
    </fieldset>
  );
}

function ModelChoice({ label, hint, server, choices, value, onChange }: {
  label: string; hint: string; server: string | null; choices: string[]; value: string | null; onChange(value: string | null): void;
}) {
  return (
    <Field label={label} hint={hint}>
      <select value={value ?? ""} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">{server ? `Server setting (${server})` : "Server setting (none)"}</option>
        {choices.map((id) => <option key={id} value={id}>{id}</option>)}
      </select>
    </Field>
  );
}

function SettingsForm({ org }: { org: Org }) {
  const { choices, ...server } = org.models;
  // One that the server no longer offers has already been replaced by the server's own.
  const offered = (id: string | null) => (id !== null && choices.includes(id) ? id : null);
  const [settings, setSettings] = useState<OrgSettings>({
    ...org.settings, models: { analyze: offered(org.settings.models.analyze), draft: offered(org.settings.models.draft) },
  });
  const setModel = (task: "analyze" | "draft") => (id: string | null) => setSettings({ ...settings, models: { ...settings.models, [task]: id } });
  const reloadMe = useReloadMe();
  const action = useAction();
  const save = (e: FormEvent) => {
    e.preventDefault();
    void action.run(async () => {
      await api("/org/settings", "PUT", settings);
      await reloadMe();
    }, "Settings saved.");
  };
  return (
    <form className="stack" onSubmit={save}>
      <Check label="Label mail in Gmail" hint="By category, priority and whether a reply is needed" checked={settings.labels} onChange={(labels) => setSettings({ ...settings, labels })} />
      <Field label="Labels appear under"><input required maxLength={40} pattern="[^\/]+" value={settings.labelPrefix} onChange={(e) => setSettings({ ...settings, labelPrefix: e.target.value })} /></Field>
      <Check label="Draft replies" hint="Drafts wait in Gmail for the owner. Nothing is ever sent." checked={settings.drafts} onChange={(drafts) => setSettings({ ...settings, drafts })} />
      <Field label="Keep hidden values for this many days" hint="Counted from the last message of a conversation. After that they cannot be revealed any more.">
        <input type="number" required min={1} max={3650} value={settings.vaultRetentionDays} onChange={(e) => setSettings({ ...settings, vaultRetentionDays: Number(e.target.value) })} />
      </Field>
      <Categories value={settings.categories} onChange={(categories) => setSettings({ ...settings, categories })} />
      {choices.length > 0 ? (
        <>
          <ModelChoice label="Model that reads mail" hint="A cloud model sees mail only after personal data was hidden. A local one may also sort mail where that failed." server={server.analyze} choices={choices} value={settings.models.analyze} onChange={setModel("analyze")} />
          <ModelChoice label="Model that writes drafts and digests" hint="Also sees hidden values only as placeholders." server={server.draft} choices={choices} value={settings.models.draft} onChange={setModel("draft")} />
        </>
      ) : <p className="quiet">Mail is read by {server.analyze ?? "no model"} and drafts are written by {server.draft ?? "no model"}. To choose here, list models in LLM_CHOICES on the server.</p>}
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
      {data && <SettingsForm org={data} />}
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
