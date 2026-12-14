import { useCallback, useReducer, useRef } from "react";
import type { Hit, Message, StepEvent, Strategy, Timings } from "../lib/api";
import { streamEvents } from "../lib/sse";

export type StepStatus = "pending" | "active" | "done" | "skipped" | "error";
export const ASK_STEPS = ["embed", "retrieve", "augment", "generate"] as const;
export type AskStep = (typeof ASK_STEPS)[number];

export interface AskParams {
  question: string;
  top_k: number;
  temperature: number;
  use_rag: boolean;
  threshold: number;
  strategy: Strategy;
  rerank: boolean;
}

export interface AskState {
  running: boolean;
  params?: AskParams;
  status: Record<AskStep, StepStatus>;
  ms: Partial<Record<AskStep, number>>;
  embed?: { model: string; text: string; dims: number; sample: number[] };
  hits: Hit[];
  retrieval?: { strategy: Strategy; rerank: boolean; timings: Timings };
  messages: Message[];
  promptChars?: number;
  answer: string;
  stats?: { model: string; prompt_tokens: number; output_tokens: number; tokens_per_sec: number | null };
  totalMs?: number;
  error?: string;
  events: StepEvent[];
}

const idle: AskState["status"] = { embed: "pending", retrieve: "pending", augment: "pending", generate: "pending" };
const initial: AskState = { running: false, status: idle, ms: {}, hits: [], messages: [], answer: "", events: [] };

type Action =
  | { type: "start"; params: AskParams }
  | { type: "event"; event: StepEvent }
  | { type: "fail"; message: string; stopped?: boolean };

/** Which pipeline step each SSE event finishes, and which step starts next. */
const FINISHES: Record<string, [AskStep, AskStep | null]> = {
  embed_query: ["embed", "retrieve"],
  retrieve: ["retrieve", "augment"],
  prompt: ["augment", "generate"],
  generate: ["generate", null],
};

function reducer(s: AskState, a: Action): AskState {
  switch (a.type) {
    case "start":
      return {
        ...initial,
        running: true,
        params: a.params,
        status: a.params.use_rag
          ? { ...idle, embed: "active" }
          : { embed: "skipped", retrieve: "skipped", augment: "active", generate: "pending" },
      };
    case "fail": {
      const status = { ...s.status };
      for (const k of ASK_STEPS) if (status[k] === "active") status[k] = "error";
      return { ...s, running: false, status, error: a.stopped ? "Stopped by you." : a.message };
    }
    case "event": {
      const ev = a.event;
      // event payloads are dynamic JSON from the backend; each case reads the fields it knows
      const d: any = ev.data;
      const next: AskState = { ...s, events: [...s.events, ev] };
      const fin = FINISHES[ev.step];
      if (fin) {
        const [done, after] = fin;
        next.status = { ...s.status, [done]: "done", ...(after ? { [after]: "active" } : {}) };
        next.ms = { ...s.ms, [done]: ev.ms };
      }
      switch (ev.step) {
        case "embed_query":
          next.embed = d;
          break;
        case "retrieve":
          next.hits = d["hits"];
          next.retrieval = { strategy: d["strategy"], rerank: d["rerank"], timings: d["timings"] };
          break;
        case "prompt":
          next.messages = d["messages"];
          next.promptChars = d["chars"];
          break;
        case "token":
          next.answer = s.answer + (d["text"] as string);
          break;
        case "generate":
          next.answer = d["answer"];
          next.stats = d;
          break;
        case "done":
          next.running = false;
          next.totalMs = ev.ms;
          break;
        case "error":
          return reducer(next, { type: "fail", message: d["message"] });
      }
      return next;
    }
  }
}

export function useAsk() {
  const [state, dispatch] = useReducer(reducer, initial);
  const abortRef = useRef<AbortController | null>(null);

  const ask = useCallback(async (params: AskParams) => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    dispatch({ type: "start", params });
    try {
      const events = streamEvents("/api/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(params),
        signal: ctrl.signal,
      });
      for await (const event of events) dispatch({ type: "event", event });
    } catch (e) {
      if (abortRef.current === ctrl) {
        dispatch({ type: "fail", message: e instanceof Error ? e.message : String(e), stopped: ctrl.signal.aborted });
      }
    }
  }, []);

  const stop = useCallback(() => abortRef.current?.abort(), []);

  return { state, ask, stop };
}
