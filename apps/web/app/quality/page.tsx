"use client";
import type { Category } from "@eei/core";
import { type FormEvent, useState } from "react";
import { useMe } from "../../components/shell";
import { Check, Failure, Field, Loading, Page, Sealed } from "../../components/ui";
import { api, type MessageDetail } from "../../lib/api";
import { categoryList, PRIORITY_NAMES } from "../../lib/format";
import { useAction, useData } from "../../lib/hooks";

type Result = Record<"category" | "priority" | "needsReply" | "directRecall" | "otherRecall" | "precision", number | null> & { messages: number };
const MEASURES: [keyof Omit<Result, "messages">, string][] = [
  ["directRecall", "Names, numbers and addresses that were hidden"],
  ["otherRecall", "Ages, places, health and similar details that were hidden"],
  ["precision", "Hidden values that had to be hidden"],
  ["category", "Right category"],
  ["priority", "Right priority"],
  ["needsReply", "Right about needing a reply"],
];
const percent = (share: number | null) => (share === null ? "Not measured" : `${(share * 100).toFixed(1)}%`);

function LabelForm({ message, onSaved }: { message: MessageDetail; onSaved(): Promise<void> }) {
  const [label, setLabel] = useState({
    category: message.category ?? "other",
    priority: message.priority ?? 3,
    needsReply: message.needsReply ?? false,
    missedDirect: 0,
    missedOther: 0,
    hiddenWrongly: 0,
  });
  const action = useAction();
  const { categories } = useMe();
  const save = (e: FormEvent) => {
    e.preventDefault();
    void action.run(async () => {
      await api(`/messages/${message.id}/label`, "PUT", label);
      await onSaved();
    });
  };
  const count = (key: "missedDirect" | "missedOther" | "hiddenWrongly", name: string, hint: string) => (
    <Field label={name} hint={hint}>
      <input type="number" required min={0} max={1000} value={label[key]} onChange={(e) => setLabel({ ...label, [key]: Number(e.target.value) })} />
    </Field>
  );
  return (
    <>
      <article className="stack">
        <h2>{message.subject ? <Sealed text={message.subject} /> : "No subject"}</h2>
        {message.summary && <p><span className="quiet">Summary: </span><Sealed text={message.summary} /></p>}
        <div className="body"><Sealed text={message.text ?? ""} /></div>
      </article>
      <form className="entry" onSubmit={save}>
        {count("missedDirect", "Names, numbers or addresses you can still read", "Count each one that should be hidden.")}
        {count("missedOther", "Other personal details you can still read", "Exact ages, home towns, health, religion, politics and the like.")}
        {count("hiddenWrongly", "Values hidden without need", "Such as a company or product taken for a person.")}
        <div className="row">
          <Field label="Right category"><select value={label.category} onChange={(e) => setLabel({ ...label, category: e.target.value as Category })}>
            {categoryList(categories).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
          </select></Field>
          <Field label="Right priority"><select value={label.priority} onChange={(e) => setLabel({ ...label, priority: Number(e.target.value) as 1 | 2 | 3 | 4 })}>
            {Object.entries(PRIORITY_NAMES).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
          </select></Field>
        </div>
        <Check label="This message needs a reply from me" checked={label.needsReply} onChange={(needsReply) => setLabel({ ...label, needsReply })} />
        <button disabled={action.busy}>Save and show the next</button>
        <Failure code={action.error} />
      </form>
    </>
  );
}

function Results({ round }: { round: number }) {
  const { data, error } = useData<{ result: Result }>(`/org/pilot?round=${round}`);
  if (error) return <Failure code={error} />;
  if (!data) return <Loading />;
  const { result } = data;
  return (
    <section className="entry" style={{ justifyItems: "stretch" }}>
      <h2>Results of the organization</h2>
      <p className="quiet">From {result.messages} checked {result.messages === 1 ? "message" : "messages"}. Only these totals are meant to be shared outside.</p>
      <div className="scroll"><table>
        <tbody>{MEASURES.map(([key, name]) => <tr key={key}><td>{name}</td><td className="number">{percent(result[key])}</td></tr>)}</tbody>
      </table></div>
    </section>
  );
}

export default function Quality() {
  const me = useMe();
  const [round, setRound] = useState(0);
  const { data, error, reload } = useData<{ message: MessageDetail | null }>("/pilot/next");
  const next = async () => {
    await reload();
    setRound((n) => n + 1);
  };
  return (
    <Page title="Quality check" intro="Check a few of your own messages to see how well personal data is hidden and mail is sorted. Your answers are stored as numbers, without any text.">
      <Failure code={error} />
      {!data && !error && <Loading />}
      {data && !data.message && <p>There is no message left to check. New ones appear after they have been analyzed.</p>}
      {data?.message && <LabelForm key={data.message.id} message={data.message} onSaved={next} />}
      {me.role !== "member" && <Results round={round} />}
    </Page>
  );
}
