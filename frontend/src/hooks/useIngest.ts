import { useCallback, useReducer } from "react";
import type { StepEvent } from "../lib/api";
import { streamEvents } from "../lib/sse";
import type { StepStatus } from "./useAsk";

export const INGEST_STEPS = ["parse", "chunk", "embed", "store"] as const;
export type IngestStep = (typeof INGEST_STEPS)[number];

export interface ChunkInfo {
  index: number;
  text: string;
  start: number;
  end: number;
  chars: number;
  preview: string;
}

export interface FileProgress {
  name: string;
  status: Record<IngestStep, StepStatus>;
  ms: Partial<Record<IngestStep, number>>;
  chars?: number;
  preview?: string;
  chunks: ChunkInfo[];
  chunkSize?: number;
  overlap?: number;
  embedDone: number;
  embed?: { model: string; dims: number; sample: number[] };
  documentId?: number;
  error?: string;
  skipped?: string;
}

export interface IngestState {
  running: boolean;
  label?: string;
  files: FileProgress[];
  totalMs?: number;
  error?: string;
  events: StepEvent[];
}

const initial: IngestState = { running: false, files: [], events: [] };

type Action =
  | { type: "start"; label: string }
  | { type: "event"; event: StepEvent }
  | { type: "fail"; message: string };

const newFile = (name: string): FileProgress => ({
  name,
  status: { parse: "active", chunk: "pending", embed: "pending", store: "pending" },
  ms: {},
  chunks: [],
  embedDone: 0,
});

function reducer(s: IngestState, a: Action): IngestState {
  if (a.type === "start") return { ...initial, running: true, label: a.label };
  if (a.type === "fail") return { ...s, running: false, error: a.message };

  const ev = a.event;
  // event payloads are dynamic JSON from the backend; each case reads the fields it knows
  const d: any = ev.data;
  const next: IngestState = { ...s, events: [...s.events, ev] };
  if (ev.step === "file") return { ...next, files: [...s.files, newFile(d["name"])] };
  if (ev.step === "done") return { ...next, running: false, totalMs: ev.ms };
  if (ev.step === "error" && !d["file"]) return { ...next, running: false, error: d["message"] };

  // every other event updates the file currently being processed (the last one)
  const files = [...s.files];
  const f = { ...files[files.length - 1], status: { ...files[files.length - 1].status } };
  const finish = (step: IngestStep, then?: IngestStep) => {
    f.status[step] = "done";
    f.ms = { ...f.ms, [step]: ev.ms };
    if (then) f.status[then] = "active";
  };
  switch (ev.step) {
    case "parse":
      finish("parse", "chunk");
      f.chars = d["chars"];
      f.preview = d["preview"];
      break;
    case "skip":
      f.skipped = d["reason"];
      for (const k of INGEST_STEPS) if (f.status[k] !== "done") f.status[k] = "skipped";
      break;
    case "chunk":
      finish("chunk", "embed");
      f.chunks = d["chunks"];
      f.chunkSize = d["chunk_size"];
      f.overlap = d["overlap"];
      break;
    case "embed_progress":
      f.embedDone = d["done"];
      break;
    case "embed":
      finish("embed", "store");
      f.embedDone = d["count"];
      f.embed = d;
      break;
    case "store":
      finish("store");
      f.documentId = d["document_id"];
      break;
    case "error":
      f.error = d["message"];
      for (const k of INGEST_STEPS) if (f.status[k] === "active") f.status[k] = "error";
      break;
  }
  files[files.length - 1] = f;
  return { ...next, files };
}

export function useIngest(onFinished: () => void) {
  const [state, dispatch] = useReducer(reducer, initial);

  const run = useCallback(
    async (label: string, url: string, init: RequestInit) => {
      dispatch({ type: "start", label });
      try {
        for await (const event of streamEvents(url, init)) dispatch({ type: "event", event });
      } catch (e) {
        dispatch({ type: "fail", message: e instanceof Error ? e.message : String(e) });
      } finally {
        onFinished();
      }
    },
    [onFinished],
  );

  const upload = useCallback(
    (files: File[], chunkSize: number, overlap: number) => {
      const form = new FormData();
      for (const f of files) form.append("files", f);
      form.append("chunk_size", String(chunkSize));
      form.append("overlap", String(overlap));
      return run(files.map((f) => f.name).join(", "), "/api/ingest", { method: "POST", body: form });
    },
    [run],
  );

  const ingestSamples = useCallback(
    (chunkSize: number, overlap: number) =>
      run("sample documents", "/api/ingest/samples", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chunk_size: chunkSize, overlap }),
      }),
    [run],
  );

  return { state, upload, ingestSamples };
}
