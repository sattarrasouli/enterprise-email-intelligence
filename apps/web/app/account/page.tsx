"use client";
import { type FormEvent, useState } from "react";
import { useMe } from "../../components/shell";
import { Failure, Field, Page } from "../../components/ui";
import { api } from "../../lib/api";
import { useAction } from "../../lib/hooks";

export default function Account() {
  const me = useMe();
  const [confirm, setConfirm] = useState("");
  const action = useAction();
  const remove = (e: FormEvent) => {
    e.preventDefault();
    void action.run(async () => {
      await api("/me", "DELETE", { confirm });
      window.location.assign("/");
    });
  };
  return (
    <Page title="Your data" intro={`Everything held here about ${me.email}.`}>
      <section className="entry">
        <h2>Take a copy</h2>
        <p style={{ maxWidth: "65ch" }}>A file with your account, your mailboxes and every stored message, with the real names and numbers filled in. Keep it somewhere safe.</p>
        <a className="button plain" href="/api/me/export">Download your data</a>
      </section>
      <section className="entry">
        <h2>Delete everything</h2>
        <p style={{ maxWidth: "65ch" }}>This disconnects your mailboxes and deletes all data about them and your account. It cannot be undone. Mail in Gmail stays as it is.</p>
        <form className="row" onSubmit={remove}>
          <Field label={`Type ${me.email} to confirm`}><input required autoComplete="off" value={confirm} onChange={(e) => setConfirm(e.target.value)} /></Field>
          <button className="danger" disabled={action.busy}>Delete your data</button>
        </form>
        <Failure code={action.error} />
      </section>
    </Page>
  );
}
