"use client";
import type { ReactNode } from "react";
import { explain } from "../lib/api";
import { pair, split } from "../lib/tokens";

/** Sanitized text with each hidden value under a seal, or opened once revealed. */
export function Sealed({ text, revealed }: { text: string; revealed?: string | null | undefined }) {
  const segments = typeof revealed === "string" ? pair(text, revealed) : split(text);
  return segments.map((segment, i) =>
    "text" in segment ? (
      segment.text
    ) : segment.value === undefined ? (
      <span key={i} className="seal" title="Hidden personal data">
        {segment.label}
      </span>
    ) : (
      <mark key={i} className="opened" title={segment.label}>
        {segment.value}
      </mark>
    ),
  );
}

export function Failure({ code }: { code: string | undefined }) {
  return code === undefined ? null : (
    <p className="failure" role="alert">
      {explain(code)}
    </p>
  );
}

export function Loading() {
  return (
    <p className="quiet" role="status">
      Loading
    </p>
  );
}

export function Page({ title, intro, children }: { title: string; intro?: ReactNode; children: ReactNode }) {
  return (
    <div className="page">
      <header className="page-head">
        <h1>{title}</h1>
        {intro && <p className="quiet">{intro}</p>}
      </header>
      {children}
    </div>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

export function Check(o: { label: string; hint?: string; checked: boolean; onChange(checked: boolean): void }) {
  return (
    <label className="check">
      <input type="checkbox" checked={o.checked} onChange={(e) => o.onChange(e.target.checked)} />
      <span>
        {o.label}
        {o.hint && <small>{o.hint}</small>}
      </span>
    </label>
  );
}
