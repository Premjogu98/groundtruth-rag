/**
 * Learning aids for Advanced mode: the code behind each step, chunk boundaries, the context budget,
 * a timing breakdown, the grounding check, run history, A/B runs, quick evaluation and the failure lab.
 */
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Hit } from "../lib/api";
import { clearRuns, loadRuns, onRunsChange, type SavedRun } from "./history";
import { SCENARIOS, type Scenario } from "./lab";
import { DIMS, type QueryMode, type SimSettings } from "./settings";
import { collectAsk, type SimAnswer, type SimDoc } from "./useSimulation";

/* ------------------------------------------------------------------ shared */

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  }, [onClose]);
  return createPortal(
    <div className="devmodal" role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
      <div className={`devmodal__box${wide ? " devmodal__box--wide" : ""}`} onClick={(e) => e.stopPropagation()}>
        <header className="devmodal__head">
          <h2>{title}</h2>
          <button type="button" className="devmodal__x" aria-label="Close" onClick={onClose}>×</button>
        </header>
        <div className="devmodal__body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

const tok = (chars: number) => Math.round(chars / 4);

/* ------------------------------------------------------------------ code view */

const STEP_KEYS = ["upload", "read", "chunk", "embed", "store", "ask", "embed_q", "search", "augment", "generate", "answer"];
type CodeMap = Record<string, { file: string; name: string; code: string }[]>;
let codeCache: Promise<CodeMap> | undefined;

export function CodeView({ step }: { step: number }) {
  const [code, setCode] = useState<CodeMap>();
  const [err, setErr] = useState("");
  const [i, setI] = useState(0);
  useEffect(() => {
    codeCache ??= fetch("/api/code").then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))));
    codeCache.then(setCode, (e: Error) => {
      codeCache = undefined;
      setErr(e.message);
    });
  }, []);
  useEffect(() => setI(0), [step]);
  const fns = code?.[STEP_KEYS[step]] ?? [];
  const f = fns[Math.min(i, fns.length - 1)];
  return (
    <div className="dev__group devcode">
      <h3>The code that runs this step</h3>
      {err && <p className="dev__note">Couldn't load the code: {err}</p>}
      {fns.length > 1 && (
        <div className="dev__seg" role="tablist" aria-label="Functions">
          {fns.map((x, j) => (
            <button key={x.name} type="button" role="tab" aria-selected={j === i} className={j === i ? "is-on" : ""} onClick={() => setI(j)}>
              {x.name}
            </button>
          ))}
        </div>
      )}
      {f && (
        <>
          <p className="dev__hint">backend/{f.file} · read live from the running server</p>
          <pre className="devcode__pre"><code>{f.code}</code></pre>
        </>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ chunk boundaries */

/** Sentences of the text that no single chunk contains whole: facts the chunker cut in two. */
export function splitSentences(doc?: SimDoc) {
  const text = doc?.text ?? "";
  const chunks = doc?.chunks ?? [];
  const spans: [number, number][] = [];
  const re = /[^.!?\n]+[.!?]+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const s = m.index + (m[0].length - m[0].trimStart().length);
    const e = m.index + m[0].length;
    if (e - s > 20) spans.push([s, e]);
  }
  return spans.filter(([s, e]) => !chunks.some((c) => c.start <= s && c.end >= e));
}

export function Boundaries({ doc }: { doc?: SimDoc }) {
  const [open, setOpen] = useState(false);
  const split = useMemo(() => splitSentences(doc), [doc]);
  if (!doc?.chunks.length) return null;
  return (
    <div className="dev__group">
      <h3>Chunk boundaries</h3>
      <p className="dev__note">
        {split.length
          ? <><b className="dev__warn">{split.length} sentence{split.length === 1 ? " is" : "s are"} cut</b> across chunk boundaries, so no single chunk holds {split.length === 1 ? "it" : "them"} whole.</>
          : "No sentence is cut: every sentence sits whole inside at least one chunk."}
      </p>
      <div className="dev__actions">
        <button type="button" className="btn" onClick={() => setOpen(true)}>View chunk boundaries</button>
      </div>
      {open && <BoundaryModal doc={doc} split={split} onClose={() => setOpen(false)} />}
    </div>
  );
}

function BoundaryModal({ doc, split, onClose }: { doc: SimDoc; split: [number, number][]; onClose: () => void }) {
  const text = doc.text ?? "";
  // cut the text at every chunk start/end and split-sentence edge, then style each piece
  const pieces = useMemo(() => {
    const cuts = new Set<number>([0, text.length]);
    doc.chunks.forEach((c) => (cuts.add(c.start), cuts.add(c.end)));
    split.forEach(([s, e]) => (cuts.add(s), cuts.add(e)));
    const xs = [...cuts].sort((a, b) => a - b);
    return xs.slice(0, -1).map((s, i) => {
      const e = xs[i + 1];
      const inChunks = doc.chunks.filter((c) => c.start <= s && c.end >= e);
      return { s, e, n: inChunks.length, first: inChunks[0]?.index ?? -1, cut: split.some(([a, b]) => a <= s && b >= e) };
    });
  }, [doc, split, text]);
  return (
    <Modal title={`Chunk boundaries · ${doc.chunks.length} chunks`} onClose={onClose} wide>
      <p className="dev__note devmodal__legend">
        <span className="bnd bnd--a">chunk</span> <span className="bnd bnd--b">next chunk</span> <span className="bnd bnd--o">overlap (in two chunks)</span>{" "}
        <span className="bnd bnd--cut">sentence cut across chunks</span> <span className="bnd bnd--gap">in no chunk</span>
      </p>
      <div className="bndtext">
        {pieces.map((p) =>
          p.e > p.s ? (
            <span
              key={p.s}
              title={p.n ? `chunk #${p.first}${p.n > 1 ? ` and #${p.first + 1} (overlap)` : ""}` : "not in any chunk (whitespace dropped by the chunker)"}
              className={`bnd ${p.n === 0 ? "bnd--gap" : p.n > 1 ? "bnd--o" : p.first % 2 ? "bnd--b" : "bnd--a"}${p.cut ? " bnd--cut" : ""}`}
            >
              {text.slice(p.s, p.e)}
            </span>
          ) : null,
        )}
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ context budget */

export function Budget({ answer }: { answer?: SimAnswer }) {
  const msgs = answer?.messages;
  if (!msgs?.length) return null;
  const sys = msgs[0]?.content ?? "";
  const user = msgs[1]?.content ?? msgs[0]?.content ?? "";
  const qAt = user.lastIndexOf("\nQuestion:");
  const ctx = qAt > 0 ? user.slice(0, qAt) : "";
  const q = qAt > 0 ? user.slice(qAt) : user;
  const parts = [
    { k: "System rules", t: tok(sys.length), c: "#64748b" },
    { k: "Retrieved chunks", t: tok(ctx.length), c: "#4f46e5" },
    { k: "Question", t: tok(q.length), c: "#0ea5e9" },
  ];
  const est = parts.reduce((a, p) => a + p.t, 0);
  const limit = answer?.promptLimit ?? 7680;
  const window = answer?.numCtx ?? 8192;
  const read = answer?.stats?.prompt_tokens;
  const cut = read != null && est > limit && read < est * 0.8;
  const scale = Math.max(window, est);
  return (
    <div className="dev__group">
      <h3>Context budget</h3>
      <div className="budget" aria-label="Context budget">
        {parts.map((p) => (
          <i key={p.k} style={{ width: `${(p.t / scale) * 100}%`, background: p.c }} title={`${p.k}: ≈ ${p.t.toLocaleString()} tokens`} />
        ))}
        <b className="budget__limit" style={{ left: `${(limit / scale) * 100}%` }} title={`Prompt limit: ${limit.toLocaleString()} tokens`} />
      </div>
      <div className="budget__keys">
        {parts.map((p) => (
          <span key={p.k}><i style={{ background: p.c }} />{p.k} ≈ {p.t.toLocaleString()}</span>
        ))}
      </div>
      <p className={`dev__note${est > limit ? " dev__warn" : ""}`}>
        A token is a word piece, about 4 characters. ≈ {est.toLocaleString()} of {limit.toLocaleString()} prompt tokens ({window.toLocaleString()}-token window, {(window - limit).toLocaleString()} kept for the answer).
        {read != null && <> The model actually read <b>{read.toLocaleString()}</b>.</>}
        {cut && <> <b>The prompt was cut:</b> it didn't fit, so Ollama silently kept only about half the window. Part of the rules or chunks never reached the model.</>}
      </p>
    </div>
  );
}

/* ------------------------------------------------------------------ timing */

export function Waterfall({ doc, answer }: { doc?: SimDoc; answer?: SimAnswer }) {
  const t = answer?.timings ?? {};
  const rows: [string, number | undefined, string][] = [
    ["Parse", doc?.ms.parse, "#94a3b8"],
    ["Chunk", doc?.ms.chunk, "#14b8a6"],
    ["Embed chunks", doc?.ms.embed, "#6366f1"],
    ["Store", doc?.ms.store, "#0f766e"],
    ["Rewrite / HyDE", answer?.ms.transform, "#a855f7"],
    ["Embed question", answer?.ms.embed, "#6366f1"],
    ["Vector search", t.vector_ms, "#0ea5e9"],
    ["Keyword search", t.keyword_ms, "#f59e0b"],
    ["Rerank", t.rerank_ms, "#ec4899"],
    ["MMR", t.mmr_ms, "#84cc16"],
    ["Build prompt", answer?.ms.prompt, "#64748b"],
    ["Generate", answer?.ms.generate, "#111827"],
    ["Grounding check", answer?.ms.grounding, "#10b981"],
  ];
  const shown = rows.filter((r) => r[1] != null) as [string, number, string][];
  if (!shown.length) return null;
  const max = Math.max(...shown.map((r) => r[1]));
  return (
    <div className="dev__group">
      <h3>Where the time went</h3>
      <div className="wf">
        {shown.map(([k, v, c]) => (
          <div key={k} className="wf__row">
            <span className="wf__k">{k}</span>
            <span className="wf__bar"><i style={{ width: `${Math.max(1, (v / max) * 100)}%`, background: c }} /></span>
            <span className="wf__v">{v < 10 ? v.toFixed(1) : Math.round(v).toLocaleString()} ms</span>
          </div>
        ))}
      </div>
      <p className="dev__note">Indexing runs once per document; the rest runs for every question. Generation usually dominates.</p>
    </div>
  );
}

/* ------------------------------------------------------------------ grounding */

const VERDICT: Record<string, [string, string]> = {
  supported: ["Supported", "The cited chunk contains its numbers and most of its words."],
  weak: ["Check this", "It cites a source, but something in it isn't in that source."],
  uncited: ["No citation", "A claim with no [n]: it can't be traced to a document."],
  abstained: ["Abstained", "The model said it doesn't know: the honest answer when the context lacks it."],
};

export function Grounding({ answer }: { answer?: SimAnswer }) {
  const g = answer?.grounding;
  if (!answer?.useRag) return null;
  if (!g) return answer?.running ? null : <div className="dev__group"><h3>Grounding check</h3><p className="dev__note">No check for this run.</p></div>;
  const scored = g.filter((x) => x.verdict !== "abstained");
  const ok = scored.filter((x) => x.verdict === "supported").length;
  return (
    <div className="dev__group">
      <h3>Grounding check{scored.length > 0 && <em> · {ok} of {scored.length} sentences supported</em>}</h3>
      <ul className="ground">
        {g.map((s, i) => (
          <li key={i} className={`ground__item ground--${s.verdict}`}>
            <span className="ground__tag" title={VERDICT[s.verdict][1]}>{VERDICT[s.verdict][0]}</span>
            <span>{s.text}{s.reason && <span className="dev__hint"> · {s.reason}</span>}</span>
          </li>
        ))}
      </ul>
      <p className="dev__note">A quick text check, not proof: it compares each cited sentence with the chunks it cites (numbers must match; most words must appear).</p>
    </div>
  );
}

/* ------------------------------------------------------------------ history */

function useRuns() {
  return useSyncExternalStore(onRunsChange, () => localStorage.getItem("groundtruth-rag:sim-history") ?? "[]");
}

const describe = (s: SimSettings) =>
  [
    s.useRag ? s.strategy : "no RAG",
    `top-${s.topK}`,
    `min ${s.minScore}`,
    s.dims !== 768 && `${s.dims}d`,
    s.rerank && "rerank",
    s.mmr && `MMR ${s.mmrLambda}`,
    s.queryMode !== "none" && s.queryMode,
    `${s.chunkMode} ${s.chunkSize}/${s.overlap}`,
    s.systemPrompt && "custom prompt",
  ].filter(Boolean).join(" · ");

export function History({ onApply }: { onApply: (s: SimSettings) => void }) {
  useRuns();
  const runs = loadRuns();
  const [open, setOpen] = useState<number>();
  return (
    <div className="dev__group">
      <h3>Run history{runs.length > 0 && <em> · last {runs.length}</em>}</h3>
      {!runs.length ? (
        <p className="dev__note">Runs appear here as you ask questions.</p>
      ) : (
        <>
          <ul className="hist">
            {runs.map((r: SavedRun) => (
              <li key={r.id} className="hist__item">
                <button type="button" className="hist__head" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? undefined : r.id)}>
                  <span className="hist__q">{r.question}</span>
                  <span className="dev__hint">{describe(r.settings)}</span>
                  <span className="hist__meta">
                    {r.hits.filter((h) => h.kept).length}/{r.hits.length} used
                    {r.grounded && ` · ${r.grounded.supported}/${r.grounded.total} grounded`}
                    {r.totalMs != null && ` · ${(r.totalMs / 1000).toFixed(1)} s`}
                  </span>
                </button>
                {open === r.id && (
                  <div className="hist__body">
                    <p>{r.answer}</p>
                    <p className="dev__hint">Chunks: {r.hits.map((h) => `${h.document.replace(/\.\w+$/, "")} #${h.chunk_index} (${h.score.toFixed(2)}${h.kept ? "" : ", dropped"})`).join(", ") || "none"}</p>
                    <button type="button" className="btn" onClick={() => onApply(r.settings)}>Use these settings</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
          <button type="button" className="dev__link" onClick={clearRuns}>Clear history</button>
        </>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ A/B */

const QM: { v: QueryMode; label: string }[] = [
  { v: "none", label: "As asked" },
  { v: "rewrite", label: "Rewrite" },
  { v: "hyde", label: "HyDE" },
];

function MiniSeg<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: { v: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="ab__ctl">
      <span>{label}</span>
      <div className="dev__seg" role="group" aria-label={`B ${label}`}>
        {options.map((o) => (
          <button key={String(o.v)} type="button" aria-pressed={value === o.v} className={value === o.v ? "is-on" : ""} onClick={() => onChange(o.v)}>{o.label}</button>
        ))}
      </div>
    </div>
  );
}

const key = (h: Hit) => `${h.document}#${h.chunk_index}`;

export function ABCompare({ answer, settings, onAdopt }: { answer?: SimAnswer; settings: SimSettings; onAdopt: (s: SimSettings) => void }) {
  const [b, setB] = useState<SimSettings>(() => ({ ...settings, strategy: settings.strategy === "hybrid" ? "vector" : "hybrid" }));
  const [res, setRes] = useState<SimAnswer>();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  if (!answer?.hits) return null;
  const run = async () => {
    setBusy(true);
    setErr("");
    try {
      setRes(await collectAsk(answer.question, b));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const aRank = new Map(answer.hits.map((h, i) => [key(h), i + 1]));
  const col = (label: string, x: SimAnswer, other?: Map<string, number>) => (
    <div className="ab__col">
      <h4>{label}</h4>
      <p className="dev__hint">{describe(label === "A (current)" ? settings : b)}</p>
      <ol className="ab__hits">
        {(x.hits ?? []).map((h, i) => {
          const was = other?.get(key(h));
          const move = other ? (was == null ? "new" : was > i + 1 ? `↑${was - i - 1}` : was < i + 1 ? `↓${i + 1 - was}` : "=") : "";
          return (
            <li key={h.id} className={h.kept ? "" : "is-dropped"}>
              <span>{h.document.replace(/\.\w+$/, "").slice(0, 14)} #{h.chunk_index}</span>
              <span>{h.score.toFixed(2)}</span>
              {move && <span className={`ab__mv ab__mv--${move === "new" ? "new" : move[0] === "↑" ? "up" : move[0] === "↓" ? "down" : "same"}`}>{move}</span>}
            </li>
          );
        })}
      </ol>
      <p className="ab__ans">{x.answer ?? x.tokens}</p>
      <p className="dev__hint">
        {(x.hits ?? []).filter((h) => h.kept).length} chunks used · {x.ms.total != null ? `${(x.ms.total / 1000).toFixed(1)} s` : "…"}
        {x.grounding?.some((g) => g.verdict !== "abstained") && ` · ${x.grounding.filter((g) => g.verdict === "supported").length}/${x.grounding.filter((g) => g.verdict !== "abstained").length} grounded`}
      </p>
    </div>
  );
  return (
    <div className="dev__group">
      <h3>A/B compare</h3>
      <p className="dev__note">Run the same question with a second set of settings (B) and see what changes.</p>
      <div className="ab__ctls">
        <MiniSeg label="Strategy" value={b.strategy} options={[{ v: "vector", label: "Vector" }, { v: "keyword", label: "Keyword" }, { v: "hybrid", label: "Hybrid" }]} onChange={(v) => setB({ ...b, strategy: v })} />
        <MiniSeg label="Top-k" value={b.topK} options={[2, 4, 6, 8].map((v) => ({ v, label: String(v) }))} onChange={(v) => setB({ ...b, topK: v })} />
        <MiniSeg label="Dims" value={b.dims} options={DIMS.map((v) => ({ v, label: String(v) }))} onChange={(v) => setB({ ...b, dims: v })} />
        <MiniSeg label="Query" value={b.queryMode} options={QM} onChange={(v) => setB({ ...b, queryMode: v })} />
        <MiniSeg label="Min score" value={b.minScore} options={[0, 0.4, 0.55, 0.7].map((v) => ({ v, label: v.toFixed(2) }))} onChange={(v) => setB({ ...b, minScore: v })} />
        <MiniSeg label="Rerank" value={b.rerank ? "on" : "off"} options={[{ v: "off", label: "Off" }, { v: "on", label: "On" }]} onChange={(v) => setB({ ...b, rerank: v === "on" })} />
        <MiniSeg label="MMR" value={b.mmr ? "on" : "off"} options={[{ v: "off", label: "Off" }, { v: "on", label: "On" }]} onChange={(v) => setB({ ...b, mmr: v === "on" })} />
      </div>
      <div className="dev__actions">
        <button type="button" className="btn btn--primary" disabled={busy || answer.running} onClick={run}>{busy ? "Running B…" : "Run B"}</button>
        {res && <button type="button" className="btn" onClick={() => onAdopt(b)}>Make B the current settings</button>}
      </div>
      {err && <p className="dev__note dev__warn">{err}</p>}
      {res && (
        <div className="ab">
          {col("A (current)", answer)}
          {col("B", res, aRank)}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ quick eval */

interface EvalQ { question: string; chunk_index: number; snippet: string; document: string }
interface EvalResult { hit1: number; hitk: number; mrr: number; top_k: number; rows: { question: string; rank: number | null }[]; ms: number }

export function QuickEval({ doc, settings }: { doc?: SimDoc; settings: SimSettings }) {
  const [qs, setQs] = useState<EvalQ[]>();
  const [scores, setScores] = useState<{ label: string; r: EvalResult }[]>([]);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  useEffect(() => {
    setQs(undefined);
    setScores([]);
  }, [doc?.name]);
  if (!doc?.documentId) return null;
  const post = async (url: string, body: unknown) => {
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail ?? `HTTP ${r.status}`);
    return r.json();
  };
  const make = async () => {
    setBusy("Writing test questions…");
    setErr("");
    try {
      const d = await post("/api/quick-eval/questions", { doc_id: doc.documentId, n: 6 });
      setQs(d.questions);
      setScores([]);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  const score = async () => {
    if (!qs) return;
    setBusy("Scoring…");
    setErr("");
    try {
      const r: EvalResult = await post("/api/quick-eval/run", {
        questions: qs, top_k: settings.topK, strategy: settings.strategy, rerank: settings.rerank, dims: settings.dims,
        mmr: settings.mmr, mmr_lambda: settings.mmrLambda, doc_filter: settings.docFilter.length ? settings.docFilter : null,
      });
      setScores((s) => [{ label: describe(settings), r }, ...s].slice(0, 6));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  return (
    <div className="dev__group">
      <h3>Measure retrieval</h3>
      <p className="dev__note">
        The LLM writes one question per sampled chunk; a run then checks whether search finds that chunk. Change a setting, score again, and compare the rows.
      </p>
      <div className="dev__actions">
        <button type="button" className="btn" disabled={!!busy} onClick={make}>{qs ? "New test questions" : "Write 6 test questions"}</button>
        <button type="button" className="btn btn--primary" disabled={!qs || !!busy} onClick={score}>Score current settings</button>
        {busy && <span className="dev__hint">{busy}</span>}
      </div>
      {err && <p className="dev__note dev__warn">{err}</p>}
      {qs && (
        <details className="dev__details">
          <summary>{qs.length} test questions</summary>
          <ol>{qs.map((q, i) => <li key={i}>{q.question} <span className="dev__hint">(chunk #{q.chunk_index}{scores[0] ? ` · found at ${scores[0].r.rows[i]?.rank ? `rank ${scores[0].r.rows[i].rank}` : "—"}` : ""})</span></li>)}</ol>
        </details>
      )}
      {scores.length > 0 && (
        <>
        <div className="dev__tablewrap">
          <table className="dev__table qe">
            <thead><tr><th>Settings</th><th title="Right chunk ranked first">hit@1</th><th title="Right chunk in the top k">hit@k</th><th title="Mean reciprocal rank">MRR</th></tr></thead>
            <tbody>
              {scores.map((s, i) => (
                <tr key={i}><td title={s.label}>{s.label}</td><td>{pct(s.r.hit1)}</td><td>{pct(s.r.hitk)}</td><td>{s.r.mrr.toFixed(2)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
        <ul className="dev__terms">
          <li>hit@1: share of questions whose right chunk came first.</li>
          <li>hit@k: share whose right chunk was anywhere in the top {settings.topK} (what the model gets to read).</li>
          <li>MRR: mean reciprocal rank. 1.00 means always first, 0.50 means usually second; higher is better.</li>
        </ul>
        </>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ failure lab */

export function LabMenu({ onRun, onClose }: { onRun: (s: Scenario) => void; onClose: () => void }) {
  return (
    <Modal title="Failure-mode lab" onClose={onClose}>
      <p className="dev__note">Each scenario breaks RAG on purpose with the real pipeline, explains why, and gives you the one change that fixes it.</p>
      <ul className="lab">
        {SCENARIOS.map((s) => (
          <li key={s.id}>
            <button type="button" className="lab__item" onClick={() => onRun(s)}>
              <b>{s.title}</b>
              <span>{s.symptom}</span>
            </button>
          </li>
        ))}
      </ul>
    </Modal>
  );
}

export function ScenarioBanner({ sc, phase, onFix, onClose }: { sc: Scenario; phase: "loading" | "broken" | "fixing" | "fixed"; onFix: () => void; onClose: () => void }) {
  return (
    <div className={`scn scn--${phase}`} role="status">
      <div className="scn__head">
        <span className="dev__badge">Lab</span>
        <b>{sc.title}</b>
        <button type="button" className="dev__link" onClick={onClose}>Exit lab</button>
      </div>
      {phase === "loading" && <p>Setting up: loading the document and asking “{sc.question}”…</p>}
      {phase === "broken" && (
        <>
          <p><b>What went wrong:</b> {sc.why}</p>
          <button type="button" className="btn btn--primary" onClick={onFix}>Fix it: {sc.fix.label}</button>
        </>
      )}
      {phase === "fixing" && <p>Applying the fix and running the question again…</p>}
      {phase === "fixed" && <p><b>Fixed with “{sc.fix.label}”.</b> {sc.fix.what} Compare the answer with the broken run in Run history (step 11).</p>}
    </div>
  );
}
