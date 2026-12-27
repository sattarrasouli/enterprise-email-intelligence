"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiFailure } from "./api";

const codeOf = (error: unknown) => (error instanceof ApiFailure ? error.code : "internal");

/** Loads `path`, again whenever it changes. Null loads nothing. */
export function useData<T>(path: string | null) {
  const [state, setState] = useState<{ path: string | null; data?: T; error?: string }>({ path: null });
  const latest = useRef(path);
  const load = useCallback(async () => {
    latest.current = path;
    if (path === null) return;
    const next = await api<T>(path).then(
      (data) => ({ path, data }),
      (error: unknown) => ({ path, error: codeOf(error) }),
    );
    // An answer that arrives after the next question is dropped.
    if (latest.current === path) setState(next);
  }, [path]);
  useEffect(() => void load(), [load]);
  const current = state.path === path ? state : undefined;
  return { data: current?.data, error: current?.error, reload: load, setData: (data: T) => setState({ path, data }) };
}

/** Runs one change at a time and keeps what went wrong. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();
  const run = async (task: () => Promise<unknown>, message?: string) => {
    setBusy(true);
    setError(undefined);
    setDone(undefined);
    try {
      await task();
      setDone(message);
    } catch (e) {
      setError(codeOf(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, done, run };
}
