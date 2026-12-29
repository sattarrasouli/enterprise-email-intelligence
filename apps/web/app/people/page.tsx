"use client";
import { type FormEvent, useState } from "react";
import { useMe } from "../../components/shell";
import { Failure, Field, Loading, Page } from "../../components/ui";
import { api, type Org, type Person, type Role } from "../../lib/api";
import { useAction, useData } from "../../lib/hooks";

const ROLE_NAMES: Record<Role, string> = { owner: "Owner", admin: "Admin", member: "Member" };

export default function People() {
  const me = useMe();
  const { data, error, setData } = useData<Org>("/org");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("member");
  const [removing, setRemoving] = useState<Person>();
  const action = useAction();
  const roles = (["member", "admin", "owner"] as const).filter((r) => r !== "owner" || me.role === "owner");
  const change = (task: () => Promise<{ people: Person[] }>, message: string) =>
    action.run(async () => {
      const { people } = await task();
      if (data) setData({ ...data, people });
      setRemoving(undefined);
    }, message);
  const invite = (e: FormEvent) => {
    e.preventDefault();
    void change(async () => {
      const answer = await api<{ people: Person[] }>("/org/people", "POST", { email, role });
      setEmail("");
      return answer;
    }, "Access given. No message is sent, so tell them to sign in here with that Google address.");
  };
  return (
    <Page title="People" intro="Everybody sees only their own mailbox and those shared with them. Admins also manage people, settings and cost, and never see others’ mail.">
      <form className="row" onSubmit={invite}>
        <Field label="Google address"><input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@company.com" /></Field>
        <Field label="Role"><select value={role} onChange={(e) => setRole(e.target.value as Role)}>{roles.map((r) => <option key={r} value={r}>{ROLE_NAMES[r]}</option>)}</select></Field>
        <button disabled={action.busy}>Give access</button>
      </form>
      {action.done && <p className="done" role="status">{action.done}</p>}
      <Failure code={error ?? action.error} />
      {!data && !error && <Loading />}
      {removing && (
        <div className="stack">
          <p>Remove {removing.email}? This also deletes their mailboxes here, with every summary and hidden value.</p>
          <div className="row">
            <button className="danger" disabled={action.busy} onClick={() => void change(() => api(`/org/people/${removing.userId}`, "DELETE"), "Person removed.")}>Remove person</button>
            <button className="plain" onClick={() => setRemoving(undefined)}>Keep person</button>
          </div>
        </div>
      )}
      {data && (
        <div className="scroll"><table>
          <thead><tr><th>Person</th><th>Role</th><th>Mailboxes</th><th></th></tr></thead>
          <tbody>{data.people.map((p) => {
            const isLocked = p.role === "owner" && me.role !== "owner";
            return (
              <tr key={p.userId}>
                <td>{p.email}{!p.signedIn && <small>Has not signed in yet</small>}</td>
                <td>{isLocked ? ROLE_NAMES[p.role] : (
                  <select aria-label={`Role of ${p.email}`} value={p.role} disabled={action.busy} onChange={(e) => void change(() => api(`/org/people/${p.userId}/role`, "PUT", { role: e.target.value }), "Role changed.")}>
                    {roles.map((r) => <option key={r} value={r}>{ROLE_NAMES[r]}</option>)}
                  </select>
                )}</td>
                <td>{p.mailboxes}</td>
                <td>{!isLocked && p.userId !== me.userId && <button className="link" onClick={() => setRemoving(p)}>Remove</button>}</td>
              </tr>
            );
          })}</tbody>
        </table></div>
      )}
    </Page>
  );
}
