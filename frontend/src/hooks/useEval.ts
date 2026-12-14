import { useCallback, useReducer, useRef } from "react";
import type { EvalConfig, EvalConfigResult } from "../lib/api";
import { streamEvents } from "../lib/sse";

export interface EvalState {
  running: boolean;
  total: number;
  questions?: number;
  skipped: number;
  status?: string;
  results: EvalConfigResult[];
  totalMs?: number;
  error?: string;
}

const initial: EvalState = { running: false, total: 0, skipped: 0, results: [] };

type Action =
  | { type: "start"; total: number }
  | { type: "event"; step: string; ms: number; data: any } // eslint-disable-line @typescript-eslint/no-explicit-any
  | { type: "fail"; message: string };

function reducer(s: EvalState, a: Action): EvalState {
  switch (a.type) {
    case "start":
      return { ...initial, running: true, total: a.total, status: "starting…" };
    case "fail":
      return { ...s, running: false, status: undefined, error: a.message };
    case "event": {
      const d = a.data;
      switch (a.step) {
        case "start":
          return { ...s, questions: d.questions, skipped: d.skipped.length, status: `${d.questions} questions over ${d.documents} documents` };
        case "index_building":
          return { ...s, status: `building a temporary index with chunk size ${d.chunk_size}…` };
        case "index":
          return { ...s, status: d.live ? `evaluating the stored index (${d.chunks} chunks)…` : `evaluating chunk size ${d.chunk_size} (${d.chunks} chunks)…` };
        case "config":
          return { ...s, results: [...s.results, d as EvalConfigResult] };
        case "done":
          return { ...s, running: false, status: undefined, totalMs: a.ms };
        case "error":
          return { ...s, running: false, status: undefined, error: d.message };
      }
      return s;
    }
  }
}

export function useEval() {
  const [state, dispatch] = useReducer(reducer, initial);
  const abort = useRef<AbortController | null>(null);

  const run = useCallback(async (configs: EvalConfig[]) => {
    abort.current?.abort();
    const ctrl = new AbortController();
    abort.current = ctrl;
    dispatch({ type: "start", total: configs.length });
    try {
      const events = streamEvents("/api/eval/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ configs }),
        signal: ctrl.signal,
      });
      for await (const ev of events) dispatch({ type: "event", step: ev.step, ms: ev.ms, data: ev.data });
    } catch (e) {
      dispatch({ type: "fail", message: ctrl.signal.aborted ? "Stopped." : e instanceof Error ? e.message : String(e) });
    }
  }, []);

  const stop = useCallback(() => abort.current?.abort(), []);
  return { state, run, stop };
}
