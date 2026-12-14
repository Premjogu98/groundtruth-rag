/**
 * Advanced mode: the knobs and raw numbers behind each Simulation step.
 *
 * Indexing settings (chunk size, overlap, mode) apply to the next upload or to "Re-chunk";
 * query settings (strategy, top-k, min score, rerank, dimensions, model, temperature,
 * max tokens, system prompt) apply to the next question or to "Re-run".
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { AppConfig, Strategy } from "../lib/api";
import { askBody, CHUNK_MODES, chunkBody, DEFAULTS, DIMS, type ChunkMode, type QueryMode, type SimSettings } from "./settings";
import type { SimAnswer, SimDoc } from "./useSimulation";
import { ABCompare, Boundaries, Budget, CodeView, Grounding, History, QuickEval, Waterfall } from "./DevExtras";

interface Props {
  step: number;
  settings: SimSettings;
  onChange: (p: Partial<SimSettings>) => void;
  /** resets the settings; returns a message describing what was done */
  onReset: () => string;
  doc?: SimDoc;
  answer?: SimAnswer;
  config?: AppConfig;
  onRechunk: () => void;
  onRerun: () => void;
  /** replace every setting (history "use these settings", A/B "make B current") */
  onApply: (s: SimSettings) => void;
  onLab: () => void;
}

export function DevPanel(p: Props) {
  const { step } = p;
  const [flash, setFlash] = useState("");
  const [tab, setTab] = useState<"controls" | "code">("controls");
  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(""), 4000);
    return () => clearTimeout(t);
  }, [flash]);
  const isDefault = JSON.stringify(p.settings) === JSON.stringify(DEFAULTS);
  const busy = !!(p.doc?.running || p.answer?.running);
  const body = (() => {
    switch (step) {
      case 0: return <ChunkControls {...p} note="Applies to the next file or sample you load." />;
      case 1: return <TextStats doc={p.doc} settings={p.settings} />;
      case 2: return <><ChunkStats doc={p.doc} /><Boundaries doc={p.doc} /><ChunkControls {...p} rechunk /></>;
      case 3: return <EmbedInfo {...p} />;
      case 4: return <><StoreInfo dims={p.settings.dims} />
        <Fold id="qe4" title="Measure retrieval quality" desc="Score how often search finds the right chunk"><QuickEval doc={p.doc} settings={p.settings} /></Fold></>;
      case 5: return <><RetrievalControls {...p} />
        <Fold id="tech5" title="More techniques" desc="HyDE, query rewriting, MMR, document filter, RAG off"><Techniques {...p} /></Fold></>;
      case 6: return <><Transform answer={p.answer} /><div className="dev__group"><h3>Query embedding</h3><DimsControl {...p} /></div><Techniques {...p} only="query" /><Rerun {...p} /></>;
      case 7: return <><HitTable answer={p.answer} />
        <Fold id="tune7" title="Change the search and re-run" desc="Strategy, top-k, minimum score, rerank, MMR, filter"><RetrievalControls {...p} compact /><Techniques {...p} only="search" /><Rerun {...p} /></Fold>
        <Fold id="ab7" title="A/B: compare two settings" desc="Same question, second settings, side by side"><ABCompare answer={p.answer} settings={p.settings} onAdopt={p.onApply} /></Fold>
        <Fold id="qe7" title="Measure retrieval quality" desc="hit@1, hit@k and MRR on test questions"><QuickEval doc={p.doc} settings={p.settings} /></Fold></>;
      case 8: return <><Budget answer={p.answer} /><PromptEditor {...p} /><Rerun {...p} /></>;
      case 9: return <><GenerationControls {...p} /><Rerun {...p} />
        <Fold id="time9" title="Where the time went" desc="Milliseconds per stage"><Waterfall doc={p.doc} answer={p.answer} /></Fold></>;
      case 10: return <><Grounding answer={p.answer} />
        <Fold id="time10" title="Where the time went" desc="Milliseconds per stage"><Waterfall doc={p.doc} answer={p.answer} /></Fold>
        <Fold id="hist10" title="Run history" desc="Your last 25 runs; re-apply any of them"><History onApply={p.onApply} /></Fold>
        <Fold id="exp10" title="Reproduce this run" desc="cURL command and a JSON download"><ExportRun {...p} /></Fold></>;
      default: return null;
    }
  })();
  return (
    <section className="dev" aria-label="Developer controls">
      <header className="dev__head">
        <span className="dev__badge">Advanced</span>
        <span>Developer controls</span>
        <button type="button" className="dev__link dev__lab" onClick={p.onLab} title="Scenarios that break RAG on purpose, and how to fix them">Failure lab</button>
        <button
          type="button"
          className="dev__link"
          disabled={isDefault || busy}
          onClick={() => setFlash(p.onReset())}
          title={busy ? "Wait for the current run to finish" : isDefault ? "Every setting is already at its default" : "Put every setting back to its default and redo this step's result with them"}
        >
          {isDefault ? "All defaults" : "Reset all"}
        </button>
      </header>
      {flash && <p className="dev__flash" role="status">✓ {flash}</p>}
      <div className="dev__seg dev__tabs" role="tablist" aria-label="Developer view">
        <button type="button" role="tab" aria-selected={tab === "controls"} className={tab === "controls" ? "is-on" : ""} onClick={() => setTab("controls")}>Controls &amp; data</button>
        <button type="button" role="tab" aria-selected={tab === "code"} className={tab === "code" ? "is-on" : ""} onClick={() => setTab("code")}>Show me the code</button>
      </div>
      {tab === "code" ? <CodeView step={step} /> : body}
    </section>
  );
}

/* ---------------------------------------------------------------- building blocks */

const FOLDS = "groundtruth-rag:dev-folds";

/** A closed-by-default section, so each step shows its main data first. Remembers what you opened. */
function Fold({ id, title, desc, children }: { id: string; title: string; desc: string; children: ReactNode }) {
  const saved = (() => {
    try {
      return JSON.parse(localStorage.getItem(FOLDS) ?? "{}");
    } catch {
      return {};
    }
  })();
  return (
    <details
      className="dev__fold"
      open={saved[id] ?? saved["*"] ?? false}
      onToggle={(e) => localStorage.setItem(FOLDS, JSON.stringify({ ...saved, [id]: (e.target as HTMLDetailsElement).open }))}
    >
      <summary><b>{title}</b><span>{desc}</span></summary>
      {children}
    </details>
  );
}

/** Plain-English one-liners for the terms the panels use. Shown under the block, not hidden in tooltips. */
const TERMS: Record<string, string> = {
  cosine: "Cosine: how close the chunk's meaning is to the question, from 0 to 1. The minimum score filter uses this.",
  vrank: "Vec: the chunk's position in the meaning (vector) ranking.",
  krank: "KW: its position in the keyword ranking.",
  bm25: "BM25: the keyword score. Higher when the chunk contains more of the question's words, especially rare ones.",
  rrf: "RRF: Reciprocal Rank Fusion. Hybrid adds 1/(60 + rank) from each list, so chunks ranked well by both rise to the top.",
  rerank: "Rerank: a second model reads the question and chunk together and re-scores them. Slower, but more accurate order.",
  used: "Used: ✓ means its cosine is at least the minimum score, so it went into the prompt. In hybrid search a chunk can rank high on keywords alone and still be dropped (✗) for a low cosine.",
};

function Terms({ keys }: { keys: string[] }) {
  return (
    <ul className="dev__terms">
      {keys.filter((k) => TERMS[k]).map((k) => <li key={k}>{TERMS[k]}</li>)}
    </ul>
  );
}

function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="dev__field">
      <span className="dev__label">{label}</span>
      {children}
      {hint && <span className="dev__hint">{hint}</span>}
    </label>
  );
}

function Slider(props: { label: string; value: number; min: number; max: number; step: number; fmt?: (v: number) => string; hint?: ReactNode; onChange: (v: number) => void }) {
  const { label, value, min, max, step, fmt = String, hint, onChange } = props;
  return (
    <Field label={`${label}: ${fmt(value)}`} hint={hint}>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} aria-label={label} />
    </Field>
  );
}

function Seg<T extends string | number>({ label, value, options, onChange, hint }: { label: string; value: T; options: { v: T; label: string; tip?: string }[]; onChange: (v: T) => void; hint?: ReactNode }) {
  return (
    <div className="dev__field">
      <span className="dev__label">{label}</span>
      <div className="dev__seg" role="group" aria-label={label}>
        {options.map((o) => (
          <button key={String(o.v)} type="button" title={o.tip} aria-pressed={value === o.v} className={value === o.v ? "is-on" : ""} onClick={() => onChange(o.v)}>
            {o.label}
          </button>
        ))}
      </div>
      {hint && <span className="dev__hint">{hint}</span>}
    </div>
  );
}

function Stats({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="dev__stats">
      {items.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

const changed = (s: SimSettings, keys: (keyof SimSettings)[]) => keys.some((k) => JSON.stringify(s[k]) !== JSON.stringify(DEFAULTS[k]));

/* ---------------------------------------------------------------- indexing */

function ChunkControls({ settings: s, onChange, doc, onRechunk, rechunk, note }: Props & { rechunk?: boolean; note?: string }) {
  const same = doc && doc.chunkSize === s.chunkSize && doc.overlap === s.overlap && (doc.chunkMode ?? "smart") === s.chunkMode;
  return (
    <div className="dev__group">
      <h3>Chunking</h3>
      <Seg<ChunkMode>
        label="Mode"
        value={s.chunkMode}
        options={(Object.keys(CHUNK_MODES) as ChunkMode[]).map((m) => ({ v: m, label: m[0].toUpperCase() + m.slice(1), tip: CHUNK_MODES[m] }))}
        onChange={(v) => onChange({ chunkMode: v })}
        hint={CHUNK_MODES[s.chunkMode]}
      />
      <Slider label="Chunk size" value={s.chunkSize} min={100} max={3000} step={50} fmt={(v) => `${v} chars`} onChange={(v) => onChange({ chunkSize: v })}
        hint="Smaller = sharper vectors but less context each; larger = more context, blurrier match." />
      <Slider label="Overlap" value={s.overlap} min={0} max={Math.min(600, s.chunkSize - 10)} step={10} fmt={(v) => `${v} chars`} onChange={(v) => onChange({ overlap: v })}
        hint="Repeats the end of one chunk at the start of the next, so a fact on a boundary isn't cut in half." />
      {note && <p className="dev__note">{note}</p>}
      {rechunk && (
        <div className="dev__actions">
          <button type="button" className="btn btn--primary" disabled={!doc?.documentId || doc.running || same} onClick={onRechunk}>
            {doc?.running ? "Re-chunking…" : "Re-chunk this document"}
          </button>
          <span className="dev__hint">{same ? "These are the settings this document was chunked with." : "Re-splits and re-embeds it with the settings above."}</span>
        </div>
      )}
    </div>
  );
}

function TextStats({ doc, settings: s }: { doc?: SimDoc; settings: SimSettings }) {
  const t = doc?.text ?? "";
  const { lines, paras, longest } = useMemo(() => {
    const ps = t.split(/\n\s*\n/).filter((x) => x.trim());
    return { lines: t.split("\n").length, paras: ps.length, longest: Math.max(0, ...ps.map((x) => x.length)) };
  }, [t]);
  const chars = doc?.chars ?? 0;
  const est = chars <= s.chunkSize ? 1 : Math.ceil((chars - s.overlap) / (s.chunkSize - s.overlap));
  return (
    <div className="dev__group">
      <h3>Structure</h3>
      <Stats items={[
        ["Lines", lines.toLocaleString()],
        ["Paragraphs", paras.toLocaleString()],
        ["Longest paragraph", `${longest.toLocaleString()} chars`],
        ["Chunks at current settings", `≈ ${est.toLocaleString()}`],
      ]} />
      <p className="dev__note">
        {longest > s.chunkSize
          ? `The longest paragraph is bigger than the chunk size (${s.chunkSize}), so it will be split mid-paragraph.`
          : `Every paragraph fits in one chunk of ${s.chunkSize} characters.`}
      </p>
    </div>
  );
}

function ChunkStats({ doc }: { doc?: SimDoc }) {
  const sizes = (doc?.chunks ?? []).map((c) => c.chars);
  if (!sizes.length) return null;
  const min = Math.min(...sizes), max = Math.max(...sizes);
  const avg = Math.round(sizes.reduce((a, b) => a + b, 0) / sizes.length);
  const bins = 10;
  const w = Math.max(1, (max - min) / bins);
  const hist = Array.from({ length: bins }, (_, i) => sizes.filter((v) => Math.min(bins - 1, Math.floor((v - min) / w)) === i).length);
  const top = Math.max(...hist);
  return (
    <div className="dev__group">
      <h3>This document's chunks</h3>
      <Stats items={[
        ["Mode", doc?.chunkMode ?? "smart"],
        ["Size / overlap", `${doc?.chunkSize} / ${doc?.overlap}`],
        ["Min · avg · max", `${min} · ${avg} · ${max}`],
        ["Chunks", sizes.length.toLocaleString()],
      ]} />
      <div className="dev__hist" aria-label="Chunk size distribution">
        {hist.map((n, i) => (
          <i key={i} style={{ height: `${(n / top) * 100}%` }} title={`${Math.round(min + i * w)}–${Math.round(min + (i + 1) * w)} chars: ${n}`} />
        ))}
      </div>
      <div className="dev__histaxis"><span>{min} chars</span><span>{max} chars</span></div>
    </div>
  );
}

function DimsControl({ settings: s, onChange }: Props) {
  return (
    <Seg<number>
      label="Embedding dimensions used for search"
      value={s.dims}
      options={DIMS.map((d) => ({ v: d, label: String(d) }))}
      onChange={(v) => onChange({ dims: v })}
      hint={s.dims === 768
        ? "All 768 numbers, searched with the HNSW index."
        : `Only the first ${s.dims} of 768 numbers (Matryoshka truncation): ${Math.round((s.dims / 768) * 100)}% of the storage, a little less precise. Scores rise and bunch together as dimensions drop.`}
    />
  );
}

const kb = (bytes: number) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${(bytes / 1024).toFixed(1)} KB`);

function EmbedInfo(p: Props) {
  const dims = p.doc?.embed?.dims ?? 768;
  const n = p.doc?.chunks.length ?? 0;
  const per = dims * 4 + 8; // pgvector: 4-byte floats + an 8-byte header
  const ms = p.doc?.ms.embed;
  return (
    <div className="dev__group">
      <h3>Storage and speed</h3>
      <Stats items={[
        ["Per vector", `${per.toLocaleString()} bytes`],
        ["This document", kb(per * n)],
        ["At 256 dims", `${kb((256 * 4 + 8) * n)} (−${Math.round((1 - 256 / dims) * 100)}%)`],
        ["Embedding speed", ms && n ? `${Math.round((n / ms) * 1000)} chunks/s` : "–"],
      ]} />
      <DimsControl {...p} />
    </div>
  );
}

function StoreInfo({ dims }: { dims: number }) {
  return (
    <div className="dev__group">
      <h3>Vector database</h3>
      <Stats items={[
        ["Engine", "PostgreSQL + pgvector"],
        ["Index", "HNSW, cosine distance"],
        ["Search dims", dims === 768 ? "768 (indexed)" : `${dims} (full scan)`],
      ]} />
      <p className="dev__mono">SELECT … , 1 - (embedding {"<=>"} $query) AS score FROM chunks ORDER BY embedding {"<=>"} $query LIMIT k;</p>
      <p className="dev__note">
        <b>HNSW</b> is a graph index: it hops between neighbouring vectors to find the closest ones without comparing every chunk.
        <b> {"<=>"}</b> is pgvector's cosine distance; 1 minus it is the similarity score shown at step 8.
      </p>
    </div>
  );
}

/* ---------------------------------------------------------------- retrieval */

const STRATS: { v: Strategy; label: string; tip: string }[] = [
  { v: "vector", label: "Vector", tip: "Vector: compares meaning, so it finds paraphrases, but can miss exact codes and names." },
  { v: "keyword", label: "Keyword", tip: "Keyword (BM25): matches the question's words exactly, so it finds codes and names, but misses synonyms." },
  { v: "hybrid", label: "Hybrid", tip: "Hybrid: runs both and merges the two rankings (Reciprocal Rank Fusion). The default." },
];

function RetrievalControls(p: Props & { compact?: boolean }) {
  const { settings: s, onChange } = p;
  return (
    <div className="dev__group">
      <h3>Retrieval{changed(s, ["strategy", "topK", "minScore", "rerank", "dims"]) && <em> · customised</em>}</h3>
      <Seg<Strategy> label="Search strategy" value={s.strategy} options={STRATS} onChange={(v) => onChange({ strategy: v })}
        hint={STRATS.find((x) => x.v === s.strategy)?.tip} />
      <Slider label="Top-k" value={s.topK} min={1} max={10} step={1} onChange={(v) => onChange({ topK: v })} hint="How many chunks the search returns." />
      <Slider label="Minimum score" value={s.minScore} min={0} max={0.9} step={0.05} fmt={(v) => v.toFixed(2)} onChange={(v) => onChange({ minScore: v })}
        hint="Chunks below this cosine similarity are dropped before the prompt. 0 keeps everything." />
      <label className="dev__check">
        <input type="checkbox" checked={s.rerank} onChange={(e) => onChange({ rerank: e.target.checked })} />
        <span>Rerank with a cross-encoder <span className="dev__hint">(reads question and chunk together; slower, more accurate order)</span></span>
      </label>
      {!p.compact && <DimsControl {...p} />}
    </div>
  );
}

function HitTable({ answer }: { answer?: SimAnswer }) {
  const hits = answer?.hits ?? [];
  if (!hits.length) return null;
  const num = (v?: number | null, d = 3) => (v == null ? "–" : v.toFixed(d));
  const has = (k: keyof (typeof hits)[number]) => hits.some((h) => h[k] != null);
  // only the columns this search produced: BM25 for keyword/hybrid, RRF for hybrid, rerank when on
  const cols: { key: string; label: string; tip: string; cell: (h: (typeof hits)[number]) => ReactNode }[] = [
    { key: "cosine", label: "Cosine", tip: "Cosine similarity to the question (the min-score filter uses this)", cell: (h) => num(h.score) },
    ...(has("vector_rank") && has("keyword_rank")
      ? [{ key: "vrank", label: "Vec", tip: "Position in the vector ranking", cell: (h: (typeof hits)[number]) => h.vector_rank ?? "–" }]
      : []),
    ...(has("keyword_rank")
      ? [
          { key: "krank", label: "KW", tip: "Position in the keyword (BM25) ranking", cell: (h: (typeof hits)[number]) => h.keyword_rank ?? "–" },
          { key: "bm25", label: "BM25", tip: "Keyword score", cell: (h: (typeof hits)[number]) => num(h.keyword_score, 2) },
        ]
      : []),
    ...(has("fused_score") ? [{ key: "rrf", label: "RRF", tip: "Reciprocal Rank Fusion score (hybrid)", cell: (h: (typeof hits)[number]) => num(h.fused_score, 4) }] : []),
    ...(has("rerank_score") ? [{ key: "rerank", label: "Rerank", tip: "Cross-encoder score", cell: (h: (typeof hits)[number]) => num(h.rerank_score, 2) }] : []),
  ];
  const short = (name: string) => {
    const n = name.replace(/\.(md|txt|pdf)$/i, "");
    return n.length > 12 ? n.slice(0, 11) + "…" : n;
  };
  return (
    <div className="dev__group">
      <h3>Ranking details{answer?.timings && <em> · {Object.entries(answer.timings).map(([k, v]) => `${k.replace("_ms", "")} ${v} ms`).join(" · ")}</em>}</h3>
      <div className="dev__tablewrap">
        <table className="dev__table">
          <thead>
            <tr>
              <th>#</th>
              <th>Chunk</th>
              {cols.map((c) => <th key={c.key} title={c.tip}>{c.label}</th>)}
              <th title="Sent to the model (scored at least the minimum)">Used</th>
            </tr>
          </thead>
          <tbody>
            {hits.map((h) => (
              <tr key={h.id} className={h.kept ? "" : "is-dropped"}>
                <td>{h.rank}</td>
                <td title={`${h.document} · chunk ${h.chunk_index}\n\n${h.content.slice(0, 240)}`}>{short(h.document)} <span className="dev__dim">#{h.chunk_index}</span></td>
                {cols.map((c) => <td key={c.key} data-col={c.key}>{c.cell(h)}</td>)}
                <td data-col="used">{h.kept ? "✓" : "✗"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Terms keys={[...cols.map((c) => c.key), "used"]} />
    </div>
  );
}

/* ---------------------------------------------------------------- generation */

function PromptEditor({ settings: s, onChange, config, answer }: Props) {
  const def = config?.defaults.system_prompt ?? "";
  const value = s.systemPrompt ?? def;
  const sent = answer?.messages?.map((m) => m.content).join("\n\n") ?? "";
  return (
    <div className="dev__group">
      <h3>System prompt{s.systemPrompt && <em> · customised</em>}</h3>
      <textarea className="dev__textarea" rows={7} value={value} maxLength={4000} onChange={(e) => onChange({ systemPrompt: e.target.value === def ? null : e.target.value })} aria-label="System prompt" />
      <div className="dev__actions">
        <button type="button" className="btn" disabled={!s.systemPrompt} onClick={() => onChange({ systemPrompt: null })}>Use the default</button>
        <span className="dev__hint">The retrieved chunks and the question are added after it as the user message.</span>
      </div>
      {sent && <Stats items={[["Prompt sent", `${sent.length.toLocaleString()} chars`], ["≈ Tokens", Math.round(sent.length / 4).toLocaleString()]]} />}
    </div>
  );
}

function GenerationControls({ settings: s, onChange, config, answer }: Props) {
  const [models, setModels] = useState<string[]>([]);
  useEffect(() => {
    fetch("/api/models").then((r) => (r.ok ? r.json() : { models: [] })).then((m) => setModels(m.models ?? []), () => setModels([]));
  }, []);
  const def = config?.llm_model ?? "default";
  return (
    <div className="dev__group">
      <h3>Generation{changed(s, ["model", "temperature", "maxTokens"]) && <em> · customised</em>}</h3>
      <Field label="Model" hint={<>Installed Ollama chat models. Add more with <code>docker exec groundtruth-ollama ollama pull &lt;name&gt;</code>.</>}>
        <select value={s.model ?? ""} onChange={(e) => onChange({ model: e.target.value || null })} aria-label="Model">
          <option value="">{def} (default)</option>
          {models.filter((m) => m !== def).map((m) => <option key={m} value={m}>{m}</option>)}
        </select>
      </Field>
      <Slider label="Temperature" value={s.temperature} min={0} max={1.5} step={0.1} fmt={(v) => v.toFixed(1)} onChange={(v) => onChange({ temperature: v })}
        hint="0 = the most likely word every time (best for facts); higher = more varied wording." />
      <Slider label="Max answer tokens" value={s.maxTokens ?? 0} min={0} max={1024} step={16} fmt={(v) => (v ? String(v) : "no limit")} onChange={(v) => onChange({ maxTokens: v >= 16 ? v : null })}
        hint="Stops the answer after this many tokens." />
      {answer?.stats && (
        <Stats items={[["Answer tokens", answer.stats.output_tokens], ["Limit", s.maxTokens ?? "none"]]} />
      )}
    </div>
  );
}

const QMODES: { v: QueryMode; label: string; tip: string }[] = [
  { v: "none", label: "As asked", tip: "Embed the question exactly as typed" },
  { v: "rewrite", label: "Rewrite", tip: "The LLM turns the question into a short search query first" },
  { v: "hyde", label: "HyDE", tip: "The LLM writes a hypothetical answer, and the search uses that" },
];

/** Advanced retrieval techniques: query transform, MMR, document filter, RAG on/off. */
function Techniques({ settings: s, onChange, doc, only }: Props & { only?: "query" | "search" }) {
  const names = useMemo(() => [...new Set((doc?.points ?? []).map((pt) => pt.document))].sort(), [doc?.points]);
  return (
    <div className="dev__group">
      <h3>Techniques{changed(s, ["queryMode", "mmr", "mmrLambda", "docFilter", "useRag"]) && <em> · customised</em>}</h3>
      {only !== "search" && (
        <Seg<QueryMode> label="Query transform" value={s.queryMode} options={QMODES} onChange={(v) => onChange({ queryMode: v })}
          hint={s.queryMode === "hyde" ? "HyDE: an invented answer looks more like the chunks than a question does, so it can match better. It costs one extra LLM call." : s.queryMode === "rewrite" ? "Rewrite: strips chatty words (“hey, quick question…”) before searching. One extra LLM call." : "The question is embedded as typed."} />
      )}
      {only !== "query" && (
        <>
          <label className="dev__check">
            <input type="checkbox" checked={s.mmr} onChange={(e) => onChange({ mmr: e.target.checked })} />
            <span>Diversify with MMR <span className="dev__hint">(skip chunks that repeat ones already picked)</span></span>
          </label>
          {s.mmr && (
            <Slider label="MMR λ (relevance vs diversity)" value={s.mmrLambda} min={0} max={1} step={0.1} fmt={(v) => v.toFixed(1)} onChange={(v) => onChange({ mmrLambda: v })}
              hint="1 = plain relevance order. Lower values trade relevance for variety." />
          )}
          {names.length > 1 && (
            <Field label="Search only these documents" hint={s.docFilter.length ? `${s.docFilter.length} selected` : "None selected: every document is searched."}>
              <div className="dev__chips">
                {names.map((n) => {
                  const on = s.docFilter.includes(n);
                  return (
                    <button key={n} type="button" aria-pressed={on} className={`dev__chip${on ? " is-on" : ""}`}
                      onClick={() => onChange({ docFilter: on ? s.docFilter.filter((x) => x !== n) : [...s.docFilter, n] })}>
                      {n.replace(/\.\w+$/, "")}
                    </button>
                  );
                })}
              </div>
            </Field>
          )}
          <label className="dev__check">
            <input type="checkbox" checked={!s.useRag} onChange={(e) => onChange({ useRag: !e.target.checked })} />
            <span>Turn retrieval off <span className="dev__hint">(ask the model alone, to see why RAG is needed)</span></span>
          </label>
        </>
      )}
    </div>
  );
}

function Transform({ answer }: { answer?: SimAnswer }) {
  if (!answer?.transform) return null;
  const t = answer.transform;
  return (
    <div className="dev__group">
      <h3>{t.mode === "hyde" ? "HyDE: the hypothetical answer that was searched" : "Rewritten search query"}</h3>
      <p className="dev__hint">You asked: “{answer.question}”</p>
      <pre className="dev__mono">{t.text}</pre>
      <p className="dev__note">{t.mode === "hyde" ? "This invented passage was embedded instead of your question. Its facts may be wrong; only its wording is used to find real chunks." : "This query was embedded and used for keyword search instead of your question."}</p>
    </div>
  );
}

function Rerun({ answer, onRerun }: Props) {
  if (!answer) return null;
  return (
    <div className="dev__actions">
      <button type="button" className="btn btn--primary" disabled={answer.running} onClick={onRerun}>
        {answer.running ? "Running…" : "Re-run this question with these settings"}
      </button>
    </div>
  );
}

/* ---------------------------------------------------------------- export */

function ExportRun({ settings, doc, answer }: Props) {
  const [copied, setCopied] = useState("");
  const req = answer?.request ?? askBody(answer?.question ?? "Your question", settings);
  const curl = `curl -N http://localhost:8000/api/ask \\\n  -H "Content-Type: application/json" \\\n  -d '${JSON.stringify(req).replace(/'/g, "'\\''")}'`;
  const copy = (label: string, text: string) => navigator.clipboard?.writeText(text).then(() => setCopied(label), () => undefined);
  const download = () => {
    const trace = {
      exported_at: new Date().toISOString(),
      settings,
      document: doc && { name: doc.name, id: doc.documentId, chars: doc.chars, chunking: { ...chunkBody(settings), used: { chunk_size: doc.chunkSize, overlap: doc.overlap, mode: doc.chunkMode } }, chunks: doc.chunks.length, timings_ms: doc.ms },
      request: req,
      retrieval: answer?.hits?.map(({ content, ...h }) => ({ ...h, preview: content.slice(0, 160) })),
      prompt: answer?.messages,
      answer: answer?.answer,
      stats: answer?.stats,
      timings_ms: answer?.ms,
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(trace, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `rag-run-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className="dev__group">
      <h3>Reproduce this run</h3>
      <p className="dev__note">The exact request the Simulation sent. Run it in a terminal to get the same event stream.</p>
      <pre className="dev__code">{curl}</pre>
      <div className="dev__actions">
        <button type="button" className="btn" onClick={() => copy("curl", curl)}>{copied === "curl" ? "Copied ✓" : "Copy cURL"}</button>
        <button type="button" className="btn btn--primary" disabled={!answer} onClick={download}>Download run (JSON)</button>
      </div>
      <p className="dev__note">The JSON has the settings, the document's chunking, every retrieved chunk with its scores, the full prompt, the answer and all timings.</p>
    </div>
  );
}
