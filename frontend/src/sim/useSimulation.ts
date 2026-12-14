/**
 * Runs the real pipelines for the simulation and keeps everything they report.
 *
 *   ingest: POST /api/ingest (or /api/ingest/samples?name=…) → parse, chunk, embed, store events
 *           then POST /api/map {dims: 3} → where every stored chunk sits in 3D (PCA of the 768-dim vectors)
 *   ask:    POST /api/ask → embed_query, retrieve, prompt, token…, generate, done
 *           plus POST /api/map {question} → where the question lands among the chunks
 */
import { useCallback, useRef, useState } from "react";
import { api, type Hit, type MapPoint, type Message, type Strategy } from "../lib/api";
import { streamEvents } from "../lib/sse";
import { askBody, chunkBody, DEFAULTS, type SimSettings } from "./settings";

export const TOP_K = DEFAULTS.topK;
export const MIN_SCORE = DEFAULTS.minScore;

export interface SimChunk {
  index: number;
  text: string;
  start: number;
  end: number;
  chars: number;
}

export interface SimDoc {
  name: string;
  running: boolean;
  error?: string;
  chars?: number;
  text?: string; // the parsed text, rebuilt from the chunk offsets
  chunks: SimChunk[];
  chunkSize?: number;
  overlap?: number;
  chunkMode?: string;
  embedDone: number;
  embed?: { model: string; dims: number; samples: number[][] };
  documentId?: number;
  ms: Partial<Record<"parse" | "chunk" | "embed" | "store", number>>;
  points: MapPoint[]; // every chunk in the database, this document's and others'
}

export interface SimAnswer {
  question: string;
  running: boolean;
  error?: string;
  embed?: { model: string; text: string; dims: number; sample: number[] };
  hits?: Hit[];
  strategy?: Strategy;
  /** the settings this answer was produced with */
  request?: ReturnType<typeof askBody>;
  topK: number;
  minScore: number;
  timings?: Record<string, number>;
  query?: { x: number; y: number; z?: number };
  messages?: Message[];
  promptChars?: number;
  tokens: string;
  answer?: string;
  stats?: { model: string; prompt_tokens: number; output_tokens: number; tokens_per_sec: number | null };
  ms: Partial<Record<"embed" | "retrieve" | "prompt" | "generate" | "total", number>>;
}

/** The parser's output, rebuilt from the chunks: each chunk knows where it came from. */
function rebuildText(chunks: SimChunk[]): string {
  let text = "";
  for (const c of chunks) if (c.end > text.length) text += c.text.slice(Math.max(0, text.length - c.start));
  return text;
}

export function useSimulation() {
  const [doc, setDoc] = useState<SimDoc>();
  const [answer, setAnswer] = useState<SimAnswer>();
  const askAbort = useRef<AbortController | null>(null);

  const ingest = useCallback(async (name: string, url: string, init: RequestInit) => {
    askAbort.current?.abort();
    setAnswer(undefined);
    let d: SimDoc = { name, running: true, chunks: [], embedDone: 0, ms: {}, points: [] };
    setDoc(d);
    const update = (patch: Partial<SimDoc>) => {
      d = { ...d, ...patch };
      setDoc(d);
    };
    try {
      for await (const ev of streamEvents(url, init)) {
        // event payloads are dynamic JSON from the backend; each case reads the fields it knows
        const x: any = ev.data;
        switch (ev.step) {
          case "parse":
            update({ chars: x.chars, ms: { ...d.ms, parse: ev.ms } });
            break;
          case "skip":
            throw new Error(`${name}: ${x.reason}`);
          case "chunk":
            update({ chunks: x.chunks, text: rebuildText(x.chunks), chunkSize: x.chunk_size, overlap: x.overlap, chunkMode: x.mode, ms: { ...d.ms, chunk: ev.ms } });
            break;
          case "embed_progress":
            update({ embedDone: x.done });
            break;
          case "embed":
            update({ embed: x, embedDone: x.count, ms: { ...d.ms, embed: ev.ms } });
            break;
          case "store":
            update({ documentId: x.document_id, ms: { ...d.ms, store: ev.ms } });
            break;
          case "error":
            throw new Error(x.message);
        }
      }
      if (d.documentId == null) throw new Error("The backend finished without storing the document.");
      const map = await api.map(undefined, 3);
      update({ running: false, points: map.points });
    } catch (e) {
      update({ running: false, error: e instanceof Error ? e.message : String(e) });
    }
  }, []);

  const upload = useCallback(
    (file: File, s: SimSettings = DEFAULTS) => {
      const form = new FormData();
      form.append("files", file);
      for (const [k, v] of Object.entries(chunkBody(s))) form.append(k, String(v));
      return ingest(file.name, "/api/ingest", { method: "POST", body: form });
    },
    [ingest],
  );

  const json = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  const useSample = useCallback(
    (name: string, s: SimSettings = DEFAULTS) => ingest(name, `/api/ingest/samples?name=${encodeURIComponent(name)}`, json(chunkBody(s))),
    [ingest],
  );

  /** Re-chunk and re-embed the current document with new settings (it gets a new id). */
  const rechunk = useCallback(
    (s: SimSettings) => {
      if (!doc?.documentId) return;
      return ingest(doc.name, `/api/documents/${doc.documentId}/rechunk`, json(chunkBody(s)));
    },
    [ingest, doc?.documentId, doc?.name],
  );

  const ask = useCallback(async (question: string, s: SimSettings = DEFAULTS) => {
    const body = askBody(question, s);
    askAbort.current?.abort();
    const ctrl = new AbortController();
    askAbort.current = ctrl;
    let a: SimAnswer = { question, running: true, tokens: "", ms: {}, request: body, topK: s.topK, minScore: s.minScore };
    setAnswer(a);
    const update = (patch: Partial<SimAnswer>) => {
      if (askAbort.current !== ctrl) return; // a newer question replaced this one
      a = { ...a, ...patch };
      setAnswer(a);
    };

    // where the question lands in the 3D map (runs alongside the answer)
    api.map(question, 3).then((m) => update({ query: m.query ?? undefined }), () => undefined);

    try {
      const events = streamEvents("/api/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      for await (const ev of events) {
        const x: any = ev.data;
        switch (ev.step) {
          case "embed_query":
            update({ embed: x, ms: { ...a.ms, embed: ev.ms } });
            break;
          case "retrieve":
            update({ hits: x.hits, strategy: x.strategy, timings: x.timings, ms: { ...a.ms, retrieve: ev.ms } });
            break;
          case "prompt":
            update({ messages: x.messages, promptChars: x.chars, ms: { ...a.ms, prompt: ev.ms } });
            break;
          case "token":
            update({ tokens: a.tokens + x.text });
            break;
          case "generate":
            update({ answer: x.answer, stats: x, ms: { ...a.ms, generate: ev.ms } });
            break;
          case "done":
            update({ running: false, ms: { ...a.ms, total: ev.ms } });
            break;
          case "error":
            throw new Error(x.message);
        }
      }
    } catch (e) {
      if (!ctrl.signal.aborted) update({ running: false, error: e instanceof Error ? e.message : String(e) });
    }
  }, []);

  const clearAnswer = useCallback(() => {
    askAbort.current?.abort();
    setAnswer(undefined);
  }, []);

  return { doc, answer, upload, useSample, rechunk, ask, clearAnswer };
}
