import { useEffect, useMemo, useRef, useState } from "react";
import { useAsk } from "../hooks/useAsk";
import { api, type ChunkPreview, type DocumentDetail, type DocumentSummary, type Hit, type Strategy, type Timings } from "../lib/api";
import { MIN_SCORE } from "../lib/defaults";
import { fmtNum } from "../lib/format";
import { streamEvents } from "../lib/sse";
import { HitList } from "./AskView";
import { RetrievalSettings, describeStrategy } from "./RetrievalSettings";
import { ChunkMap, Spinner } from "./ui";

interface Snapshot {
  label: string;
  answer: string;
  inPrompt: number;
}

function Slider(props: { label: string; value: number; min: number; max: number; step?: number; accent: string; fmt?: (v: number) => string; onChange: (v: number) => void; title?: string }) {
  const { label, value, min, max, step = 1, accent, fmt = String, onChange, title } = props;
  return (
    <label className="flex items-center gap-2 text-sm text-slate-600" title={title}>
      <span className="w-24 shrink-0">{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(+e.target.value)} className={`w-40 ${accent}`} />
      <span className="w-12 font-mono">{fmt(value)}</span>
    </label>
  );
}

/* ------------------------------------------------------------------------- */
/* Section 1: retrieval + generation settings                                */
/* ------------------------------------------------------------------------- */
function RetrievalLab(props: { docCount: number; refreshKey: string; onOpenHit: (h: Hit) => void }) {
  const { docCount, refreshKey, onOpenHit } = props;
  const [question, setQuestion] = useState("How many PTO days do I get after 6 years?");
  const [topK, setTopK] = useState(4);
  const [threshold, setThreshold] = useState(MIN_SCORE);
  const [temperature, setTemperature] = useState(0.2);
  const [strategy, setStrategy] = useState<Strategy>("hybrid");
  const [rerank, setRerank] = useState(false);
  const [timings, setTimings] = useState<Timings>({});
  const [hits, setHits] = useState<Hit[]>([]);
  const [ms, setMs] = useState<number>();
  const [error, setError] = useState<string>();
  const [baseline, setBaseline] = useState<{ hits: Hit[]; label: string }>();
  const [previous, setPrevious] = useState<Snapshot>();
  const asker = useAsk();

  // live retrieval: no LLM involved, so it answers in ~50 ms and can follow the sliders
  useEffect(() => {
    if (!question.trim()) {
      setHits([]);
      return;
    }
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      api.retrieve(question.trim(), topK, threshold, strategy, rerank, ctrl.signal).then(
        (r) => {
          setHits(r.hits);
          setTimings(r.timings);
          setMs(r.ms);
          setError(undefined);
        },
        (e: Error) => e.name !== "AbortError" && setError(e.message),
      );
    }, 250);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [question, topK, threshold, strategy, rerank, refreshKey]);

  const keptIds = useMemo(() => new Set(hits.filter((h) => h.kept).map((h) => h.id)), [hits]);
  const baseIds = useMemo(() => new Set(baseline?.hits.filter((h) => h.kept).map((h) => h.id)), [baseline]);
  const left = baseline?.hits.filter((h) => h.kept && !keptIds.has(h.id)) ?? [];
  const label = `${describeStrategy(strategy, rerank)} · top-k ${topK} · min ${threshold ? threshold.toFixed(2) : "off"}`;

  const run = () => {
    const s = asker.state;
    if (s.answer && !s.running && !s.error)
      setPrevious({
        label: `${s.params ? describeStrategy(s.params.strategy, s.params.rerank) : ""} · top-k ${s.params?.top_k} · min ${s.params?.threshold ? s.params.threshold.toFixed(2) : "off"} · temp ${s.params?.temperature.toFixed(1)}`,
        answer: s.answer,
        inPrompt: s.hits.filter((h) => h.kept).length,
      });
    asker.ask({ question: question.trim(), top_k: topK, threshold, temperature, use_rag: true, strategy, rerank });
  };
  const now = asker.state;

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <h2 className="text-lg font-semibold text-slate-800">1 · Retrieval settings</h2>
      <p className="mb-3 text-[13px] text-slate-500">
        Drag a slider and the retrieved chunks update instantly (retrieval needs no LLM). Pin a baseline to see exactly which chunks enter or leave the prompt, then run the
        model to see how the answer changes.
      </p>
      <input
        value={question}
        onChange={(e) => setQuestion(e.target.value)}
        placeholder="Question…"
        className="mb-3 w-full rounded-lg border border-slate-300 px-3 py-2 text-[15px] outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
      />
      <div className="mb-4 flex flex-wrap gap-x-8 gap-y-2">
        <Slider label="top-k" value={topK} min={1} max={10} accent="accent-amber-500" onChange={setTopK} title="How many nearest chunks to fetch" />
        <Slider label="min score" value={threshold} min={0} max={0.9} step={0.01} accent="accent-sky-500" fmt={(v) => (v === 0 ? "off" : v.toFixed(2))} onChange={setThreshold} title="Drop chunks scoring below this" />
        <Slider label="temperature" value={temperature} min={0} max={1} step={0.1} accent="accent-emerald-500" fmt={(v) => v.toFixed(1)} onChange={setTemperature} title="Only affects the answer, not retrieval" />
      </div>

      <div className="mb-4">
        <RetrievalSettings strategy={strategy} rerank={rerank} onChange={(s) => { setStrategy(s.strategy); setRerank(s.rerank); }} />
      </div>

      {docCount === 0 && <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">No documents yet: click <b>Load samples</b>.</p>}
      {error && <p className="mb-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800">{error}</p>}

      <div className="mb-2 flex flex-wrap items-center gap-3">
        <h3 className="text-sm font-semibold text-slate-700">
          Retrieved <span className="font-normal text-slate-400">· {keptIds.size} of {hits.length} reach the prompt{ms !== undefined && ` · ${Math.round(ms)} ms`}{Object.keys(timings).length > 0 && ` (${Object.entries(timings).map(([k, v]) => `${k.replace("_ms", "")} ${Math.round(v)}`).join(", ")})`}</span>
        </h3>
        <div className="ml-auto flex items-center gap-2">
          {baseline && (
            <button type="button" onClick={() => setBaseline(undefined)} className="text-xs text-slate-400 hover:text-slate-600">
              clear baseline
            </button>
          )}
          <button type="button" disabled={!hits.length} onClick={() => setBaseline({ hits, label })} className="rounded-lg border border-slate-300 px-3 py-1 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40">
            {baseline ? "Re-pin baseline" : "Pin as baseline"}
          </button>
        </div>
      </div>
      {baseline && <p className="mb-2 text-xs text-slate-500">Comparing with the pinned baseline: <b>{baseline.label}</b></p>}
      {hits.length > 0 && (
        <HitList
          hits={hits}
          threshold={threshold}
          onOpen={onOpenHit}
          badge={(h) =>
            baseline && h.kept && !baseIds.has(h.id) ? <span className="rounded bg-emerald-100 px-1.5 text-xs font-semibold text-emerald-700">new</span> : null
          }
        />
      )}
      {left.length > 0 && (
        <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">
          <b>Left the prompt</b> since the baseline:{" "}
          {left.map((h) => (
            <span key={h.id} className="mr-2 inline-block rounded bg-white px-1.5 font-mono text-xs">
              {h.document.replace(/\..*$/, "")} #{h.chunk_index} ({h.score.toFixed(2)})
            </span>
          ))}
        </div>
      )}

      <div className="mt-5 flex items-center gap-3">
        {asker.state.running ? (
          <button key="stop" type="button" onClick={asker.stop} className="rounded-lg bg-rose-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-rose-700">
            Stop
          </button>
        ) : (
          <button key="run" type="button" onClick={run} disabled={!question.trim()} className="rounded-lg bg-indigo-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-40">
            Run the model with these settings
          </button>
        )}
        <span className="text-xs text-slate-400">The previous run stays on screen next to the new one.</span>
      </div>

      {(previous || now.params) && (
        <div className="mt-3 grid gap-3 md:grid-cols-2">
          <div className="rounded-lg border border-slate-200 p-3">
            <div className="mb-1 text-xs font-semibold tracking-wide text-slate-500 uppercase">Previous run</div>
            {previous ? (
              <>
                <div className="mb-2 font-mono text-[11px] text-slate-400">{previous.label} · {previous.inPrompt} chunks in prompt</div>
                <p className="text-[14px] leading-relaxed whitespace-pre-wrap text-slate-700">{previous.answer}</p>
              </>
            ) : (
              <p className="text-sm text-slate-400">Change a setting and run again to compare.</p>
            )}
          </div>
          <div className="rounded-lg border border-indigo-200 bg-indigo-50/30 p-3">
            <div className="mb-1 flex items-center gap-2 text-xs font-semibold tracking-wide text-indigo-700 uppercase">
              This run {now.running && <Spinner tone="emerald" />}
            </div>
            {now.params && (
              <div className="mb-2 font-mono text-[11px] text-slate-400">
                top-k {now.params.top_k} · min {now.params.threshold ? now.params.threshold.toFixed(2) : "off"} · temp {now.params.temperature.toFixed(1)} · {now.hits.filter((h) => h.kept).length} chunks in prompt
              </div>
            )}
            <p className={`text-[14px] leading-relaxed whitespace-pre-wrap text-slate-800 ${now.running ? "caret" : ""}`}>{now.answer}</p>
            {now.error && <p className="text-sm text-rose-700">{now.error}</p>}
          </div>
        </div>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------------- */
/* Section 2: chunking                                                       */
/* ------------------------------------------------------------------------- */
function ChunkLab(props: { docs: DocumentSummary[]; onChanged: () => void }) {
  const { docs, onChanged } = props;
  const [docName, setDocName] = useState<string>();
  const [size, setSize] = useState(300);
  const [overlap, setOverlap] = useState(50);
  const [stored, setStored] = useState<DocumentDetail>();
  const [preview, setPreview] = useState<ChunkPreview>();
  const [status, setStatus] = useState<{ running: boolean; text?: string; error?: string }>({ running: false });
  const sizeRef = useRef(size);
  sizeRef.current = size;

  const doc = docs.find((d) => d.name === docName) ?? docs[0];
  const invalid = overlap >= size || size < 50;
  // re-chunking replaces the document (new id); until the list refreshes, don't ask about the old one
  const [replacedId, setReplacedId] = useState<number>();
  const live = !!doc && doc.id !== replacedId;

  useEffect(() => {
    if (!doc) return setStored(undefined);
    if (!live) return;
    api.document(doc.id).then(setStored, () => setStored(undefined));
  }, [doc?.id, doc?.chunks, live]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!doc || invalid || !live) return;
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      api.chunkPreview(doc.id, size, overlap, ctrl.signal).then(setPreview, () => undefined);
    }, 150);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [doc?.id, size, overlap, invalid, live]); // eslint-disable-line react-hooks/exhaustive-deps

  const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : 0);
  const apply = async () => {
    if (!doc) return;
    setDocName(doc.name); // re-chunking gives the document a new id (and list position): keep following it by name
    setStatus({ running: true, text: "re-chunking…" });
    setReplacedId(doc.id);
    try {
      for await (const ev of streamEvents(`/api/documents/${doc.id}/rechunk`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chunk_size: size, overlap }),
      })) {
        const d = ev.data as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
        if (ev.step === "chunk") setStatus({ running: true, text: `${d.count} chunks, embedding…` });
        if (ev.step === "store") setStatus({ running: true, text: "stored" });
        if (ev.step === "error") throw new Error(d.message);
      }
      setStatus({ running: false, text: `Done. “${doc.name}” is now stored with chunk size ${size} / overlap ${overlap}. Ask the same question again to see the effect.` });
    } catch (e) {
      setReplacedId(undefined); // the old document is still there
      setStatus({ running: false, error: e instanceof Error ? e.message : String(e) });
    } finally {
      onChanged();
    }
  };

  if (!doc)
    return (
      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-lg font-semibold text-slate-800">2 · Chunking</h2>
        <p className="text-sm text-slate-400">Ingest a document first.</p>
      </section>
    );

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <h2 className="text-lg font-semibold text-slate-800">2 · Chunking</h2>
      <p className="mb-3 text-[13px] text-slate-500">
        Chunk size decides how much text each vector represents. Small chunks are precise but can lose context; big chunks keep context but blur the meaning and fill the prompt. Preview
        a different size without touching the database, then apply it to re-embed the document.
      </p>
      <div className="mb-4 flex flex-wrap items-center gap-x-8 gap-y-2">
        <label className="flex items-center gap-2 text-sm text-slate-600">
          document
          <select value={doc.name} onChange={(e) => setDocName(e.target.value)} className="rounded border border-slate-300 px-2 py-1 text-sm">
            {docs.map((d) => (
              <option key={d.id}>{d.name}</option>
            ))}
          </select>
        </label>
        <Slider label="chunk size" value={size} min={100} max={2000} step={50} accent="accent-pink-500" onChange={setSize} />
        <Slider label="overlap" value={overlap} min={0} max={500} step={10} accent="accent-pink-500" onChange={setOverlap} />
      </div>
      {invalid && <p className="mb-3 text-sm text-rose-600">Overlap must be smaller than the chunk size.</p>}

      <div className="space-y-3">
        <div>
          <div className="mb-1 flex items-baseline gap-2 text-xs text-slate-500">
            <b className="text-slate-700">Stored now</b>
            {stored && <span>{stored.chunks.length} chunks · avg {avg(stored.chunks.map((c) => c.content.length))} chars</span>}
          </div>
          {stored && <ChunkMap chunks={stored.chunks.map((c) => ({ index: c.chunk_index, start: c.start_char, end: c.end_char }))} total={stored.content.length} />}
        </div>
        <div>
          <div className="mb-1 flex items-baseline gap-2 text-xs text-slate-500">
            <b className="text-pink-700">Preview</b>
            {preview && !invalid && <span>{preview.chunks.length} chunks · avg {avg(preview.chunks.map((c) => c.chars))} chars · {fmtNum(preview.chunks.length * 768)} numbers to store</span>}
          </div>
          {preview && !invalid && <ChunkMap chunks={preview.chunks} total={preview.total} />}
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button type="button" disabled={invalid || status.running} onClick={apply} className="rounded-lg bg-pink-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-pink-700 disabled:opacity-40">
          Apply: re-chunk &amp; re-embed this document
        </button>
        {status.running && (
          <span className="flex items-center gap-2 text-sm text-slate-500">
            <Spinner tone="violet" /> {status.text}
          </span>
        )}
        {!status.running && status.text && <span className="text-sm text-emerald-700">{status.text}</span>}
        {status.error && <span className="text-sm text-rose-700">{status.error}</span>}
      </div>
    </section>
  );
}

export function PlaygroundView(props: { docs: DocumentSummary[]; refreshKey: string; onChanged: () => void; onOpenHit: (h: Hit) => void }) {
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-5">
      <RetrievalLab docCount={props.docs.length} refreshKey={props.refreshKey} onOpenHit={props.onOpenHit} />
      <ChunkLab docs={props.docs} onChanged={props.onChanged} />
    </div>
  );
}
