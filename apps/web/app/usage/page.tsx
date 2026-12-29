"use client";
import { useState } from "react";
import { Failure, Field, Loading, Page } from "../../components/ui";
import type { Usage } from "../../lib/api";
import { usd } from "../../lib/format";
import { useData } from "../../lib/hooks";
import { sumUsage } from "../../lib/usage";

const TASK_NAMES = { analyze: "Reading mail", draft: "Drafting replies", digest: "Writing digests" };
const count = (n: number) => n.toLocaleString();

export default function UsagePage() {
  const [days, setDays] = useState("30");
  const { data, error } = useData<{ usage: Usage[] }>(`/org/usage?days=${days}`);
  const rows = data && sumUsage(data.usage);
  return (
    <Page title="Models and cost" intro="What each model was used for. Costs follow the prices set on the server.">
      <div><Field label="Period"><select value={days} onChange={(e) => setDays(e.target.value)}><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="365">Last year</option></select></Field></div>
      <Failure code={error} />
      {!data && !error && <Loading />}
      {rows?.length === 0 && <p>No model was used in this period.</p>}
      {!!rows?.length && (
        <div className="scroll"><table>
          <thead><tr><th>Task</th><th>Model</th><th className="number">Runs</th><th className="number">Failed</th><th className="number">Tokens in</th><th className="number">Tokens out</th><th className="number">Average time</th><th className="number">Cost</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={`${r.task} ${r.model}`}>
              <td>{TASK_NAMES[r.task]}</td><td>{r.model}</td><td className="number">{count(r.runs)}</td><td className="number">{count(r.failed)}</td>
              <td className="number">{count(r.inputTokens)}</td><td className="number">{count(r.outputTokens)}</td><td className="number">{(r.averageMs / 1000).toFixed(1)} s</td><td className="number">{usd(r.costUsd)}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </Page>
  );
}
