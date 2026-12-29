"use client";
import { useState } from "react";
import { Failure, Loading, Page } from "../../components/ui";
import type { AuditEntry } from "../../lib/api";
import { fullTime } from "../../lib/format";
import { useData } from "../../lib/hooks";

const PAGE = 100;
const ACTIONS: Record<string, string> = {
  "mailbox.connected": "Connected a mailbox",
  "mailbox.deleted": "Disconnected a mailbox",
  "mailbox.settings_changed": "Changed mailbox settings",
  "mailbox.shared": "Shared a mailbox",
  "mailbox.unshared": "Stopped sharing a mailbox",
  "message.revealed": "Revealed a message",
  "digest.revealed": "Revealed a digest",
  "org.settings_changed": "Changed organization settings",
  "user.invited": "Gave somebody access",
  "user.role_changed": "Changed a role",
  "user.removed": "Removed a person",
  "user.exported": "Exported their data",
};

export default function Audit() {
  const [offset, setOffset] = useState(0);
  const { data, error } = useData<{ entries: AuditEntry[] }>(`/org/audit?offset=${offset}`);
  return (
    <Page title="Audit log" intro="Who revealed, shared, changed or deleted something. Entries cannot be edited here.">
      <Failure code={error} />
      {!data && !error && <Loading />}
      {data?.entries.length === 0 && <p>Nothing has been recorded yet.</p>}
      {!!data?.entries.length && (
        <div className="scroll"><table>
          <thead><tr><th>Time</th><th>Who</th><th>What</th><th>ID</th></tr></thead>
          <tbody>{data.entries.map((e) => (
            <tr key={e.id}>
              <td>{fullTime(e.createdAt)}</td>
              <td>{e.actorEmail ?? (e.actorId ? "A removed person" : "Command line")}</td>
              <td>{ACTIONS[e.action] ?? e.action}</td>
              <td className="quiet">{e.subjectId}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      <div className="row">
        {offset > 0 && <button className="plain" onClick={() => setOffset(offset - PAGE)}>Newer entries</button>}
        {data?.entries.length === PAGE && <button className="plain" onClick={() => setOffset(offset + PAGE)}>Older entries</button>}
      </div>
    </Page>
  );
}
