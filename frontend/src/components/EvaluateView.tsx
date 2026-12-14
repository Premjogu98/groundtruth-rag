import { useCallback, useEffect, useMemo, useState } from "react";
import { useEval } from "../hooks/useEval";
import { api, type DocumentSummary, type EvalConfig, type EvalConfigResult, type EvalQuestion, type Strategy } from "../lib/api";
import { streamEvents } from "../lib/sse";
import { describeStrategy } from "./RetrievalSettings";
import { Spinner } from "./ui";

const STRATEGIES: { strategy: Strategy; rerank: boolean }[] = [
  { strategy: "vector", rerank: false },
  { strategy: "keyword", rerank: false },
  { strategy: "hybrid", rerank: false },
  { strategy: "vector", rerank: true },
  { strategy: "hybrid", rerank: true },
];
const CHUNKINGS = [
  { key: "stored", label: "stored index", size: null as number | null, overlap: null as number | null },
  { key: "400", label: "400 / 80", size: 400, overlap: 80 },
  { key: "200", label: "200 / 40", size: 200, overlap: 40 },
];

const stratKey = (s: { strategy: Strategy; rerank: boolean }) => `${s.strategy}${s.rerank ? "+rerank" : ""}`;
const chunkLabel = (c: { chunk_size: number | null; overlap: number | null }) => (c.chunk_size ? `${c.chunk_size}/${c.overlap} chars` : "stored index");
const label = (r: EvalConfigResult) => `${describeStrategy(r.strategy, r.rerank)} · ${chunkLabel(r)}`;
const pct = (v: number) => v.toFixed(2);

/** What the numbers say, in sentences (computed from the results, not canned). */
function insights(results: EvalConfigResult[]): string[] {
  const out: string[] = [];
  if (!results.length) return out;
  const by = (strategy: Strategy, rerank: boolean, size: number | null) => results.find((r) => r.strategy === strategy && r.rerank === rerank && r.chunk_size === size);
  const best = [...results].sort((a, b) => b.summary.mrr - a.summary.mrr || b.summary.hit1 - a.summary.hit1)[0];
  out.push(`Best ranking: ${label(best)}, with MRR ${best.summary.mrr.toFixed(3)} and the answer ranked first for ${Math.round(best.summary.hit1 * best.summary.n)} of ${best.summary.n} questions.`);
  for (const size of [...new Set(results.map((r) => r.chunk_size))]) {
    const where = size ? `at chunk size ${size}` : "on the stored index";
    const v = by("vector", false, size), vr = by("vector", true, size), k = by("keyword", false, size), h = by("hybrid", false, size);
    if (v && vr)
      out.push(
        `Reranking ${where}: hit@1 ${pct(v.summary.hit1)} → ${pct(vr.summary.hit1)}, MRR ${v.summary.mrr.toFixed(3)} → ${vr.summary.mrr.toFixed(3)}, for ${Math.round(vr.summary.avg_ms - v.summary.avg_ms)} ms more per question.`,
      );
    if (v && k && h)
      out.push(
        `Hybrid ${where}: MRR ${h.summary.mrr.toFixed(3)}, against ${v.summary.mrr.toFixed(3)} for vector and ${k.summary.mrr.toFixed(3)} for keyword alone` +
          (h.summary.mrr < Math.max(v.summary.mrr, k.summary.mrr) ? ". Fusing two rankings is not automatically better than the stronger one." : "."),
      );
  }
  const sizes = [...new Set(results.map((r) => r.chunk_size))];
  if (sizes.length > 1) {
    const mrrAt = (size: number | null) => {
      const rs = results.filter((r) => r.chunk_size === size);
      return rs.reduce((a, r) => a + r.summary.mrr, 0) / (rs.length || 1);
    };
    out.push("Average MRR by chunk size: " + sizes.map((s) => `${s ?? "stored"}: ${mrrAt(s).toFixed(3)}`).join(" · ") + ".");
  }
  return out;
}

function rankTone(rank: number | null) {
  if (rank === 1) return "bg-emerald-500 text-white";
  if (rank !== null && rank <= 3) return "bg-lime-300 text-lime-900";
  if (rank !== null && rank <= 5) return "bg-amber-300 text-amber-900";
  if (rank !== null) return "bg-orange-300 text-orange-900";
  return "bg-rose-500 text-white";
}

/* ------------------------------------------------------------------------ */
export function EvaluateView(props: { docs: DocumentSummary[]; docsKey: string; onChanged: () => void }) {
  const { docs, docsKey, onChanged } = props;
  const { state, run, stop } = useEval();
  const [questions, setQuestions] = useState<EvalQuestion[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set(STRATEGIES.map(stratKey)));
  const [chunkings, setChunkings] = useState<Set<string>>(new Set(["stored"]));
  const [loading, setLoading] = useState<string>();
  const [setupError, setSetupError] = useState<string>();
  const [onlyProblems, setOnlyProblems] = useState(true);
  const [selectedQ, setSelectedQ] = useState<number>();

  const reloadQuestions = useCallback(() => api.evalQuestions().then(setQuestions, (e: Error) => setSetupError(e.message)), []);
  useEffect(() => void reloadQuestions(), [reloadQuestions, docsKey]);

  const docNames = useMemo(() => new Set(docs.map((d) => d.name)), [docs]);
  const runnable = questions.filter((q) => docNames.has(q.expected_doc));
  const configs: EvalConfig[] = useMemo(
    () =>
      CHUNKINGS.filter((c) => chunkings.has(c.key)).flatMap((c) =>
        STRATEGIES.filter((s) => picked.has(stratKey(s))).map((s) => ({
          id: `${stratKey(s)}@${c.key}`,
          strategy: s.strategy,
          rerank: s.rerank,
          chunk_size: c.size,
          overlap: c.overlap,
        })),
      ),
    [picked, chunkings],
  );

  const toggle = <T,>(set: Set<T>, v: T, apply: (s: Set<T>) => void) => {
    const next = new Set(set);
    if (next.has(v)) next.delete(v);
    else next.add(v);
    apply(next);
  };

  const loadDocs = async () => {
    setLoading("Loading documents…");
    setSetupError(undefined);
    try {
      let n = 0;
      for await (const ev of streamEvents("/api/ingest/eval", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })) {
        if (ev.step === "store") setLoading(`Ingested ${++n} documents…`);
        if (ev.step === "error") throw new Error(String((ev.data as { message?: string }).message));
      }
      await api.seedEval();
    } catch (e) {
      setSetupError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(undefined);
      onChanged();
      void reloadQuestions();
    }
  };

  const loadQuestions = async () => {
    try {
      await api.seedEval();
      await reloadQuestions();
    } catch (e) {
      setSetupError((e as Error).message);
    }
  };

  const sorted = useMemo(() => [...state.results].sort((a, b) => b.summary.mrr - a.summary.mrr || b.summary.hit1 - a.summary.hit1), [state.results]);
  const best = (f: (r: EvalConfigResult) => number, dir: 1 | -1 = 1) => (sorted.length ? Math.max(...sorted.map((r) => dir * f(r))) * dir : 0);
  const qById = useMemo(() => new Map(questions.map((q) => [q.id, q])), [questions]);
  const qIds = state.results[0]?.rows.map((r) => r.id) ?? [];
  const shownIds = qIds.filter((id) => !onlyProblems || state.results.some((r) => r.rows.find((x) => x.id === id)?.rank !== 1));
  const notes = useMemo(() => (state.running ? [] : insights(state.results)), [state.results, state.running]);

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-5">
      <div>
        <h2 className="text-lg font-semibold text-slate-800">Evaluate retrieval</h2>
        <p className="text-[13px] leading-relaxed text-slate-500">
          “Does it feel right?” does not scale. Each test question names the document and the exact text that answers it. We run every question through a retrieval setup and
          check whether, and how high, a chunk containing that text comes back. No LLM is involved, so a run is fast and repeatable, and any change you make (strategy, reranking, chunk
          size) shows up as a number.
        </p>
      </div>

      {/* ------------------------------------------------------------ setup */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <h3 className="mb-3 font-semibold text-slate-800">1 · Data</h3>
        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <div className="text-sm text-slate-600">
              <b>{docs.length}</b> documents ingested · <b>{questions.length}</b> questions · <b>{runnable.length}</b> runnable
              {questions.length > runnable.length && <span className="text-amber-700"> ({questions.length - runnable.length} skipped: their document isn't ingested)</span>}
            </div>
            <p className="mt-1 text-xs text-slate-400">
              The evaluation set is 8 fictional documents (the 2 samples plus 6 more with look-alike policies, error codes and numbers) and 34 questions.
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button type="button" disabled={!!loading} onClick={loadDocs} className="rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-40">
                Load evaluation documents &amp; questions
              </button>
              <button type="button" onClick={loadQuestions} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50" title="Only the built-in questions, keeping your documents as they are">
                Load questions only
              </button>
              {loading && (
                <span className="flex items-center gap-2 text-sm text-slate-500">
                  <Spinner tone="violet" /> {loading}
                </span>
              )}
            </div>
            {setupError && <p className="mt-2 text-sm text-rose-700">{setupError}</p>}
          </div>
          <AddQuestion docs={docs} onAdded={reloadQuestions} />
        </div>
        <details className="mt-4">
          <summary className="cursor-pointer text-sm font-medium text-slate-600 select-none">Show the {questions.length} questions</summary>
          <ul className="mt-2 max-h-72 divide-y divide-slate-100 overflow-auto rounded-lg border border-slate-200 text-sm">
            {questions.map((q) => (
              <li key={q.id} className="flex items-start gap-3 px-3 py-1.5">
                <div className="min-w-0 flex-1">
                  <div className="text-slate-800">{q.question}</div>
                  <div className="text-xs text-slate-400">
                    {q.expected_doc} · must contain “{q.snippet}”
                  </div>
                </div>
                {!q.builtin && <span className="rounded bg-indigo-50 px-1.5 text-xs text-indigo-700">yours</span>}
                <button type="button" aria-label={`delete question ${q.id}`} onClick={() => api.deleteEvalQuestion(q.id).then(reloadQuestions)} className="text-slate-300 hover:text-rose-600">
                  ×
                </button>
              </li>
            ))}
          </ul>
        </details>
      </section>

      {/* ------------------------------------------------------- experiment */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <h3 className="mb-3 font-semibold text-slate-800">2 · Experiment</h3>
        <div className="flex flex-wrap gap-x-10 gap-y-3 text-sm">
          <fieldset>
            <legend className="mb-1 text-xs font-semibold tracking-wide text-slate-500 uppercase">Retrieval</legend>
            <div className="flex flex-col gap-1">
              {STRATEGIES.map((s) => (
                <label key={stratKey(s)} className="flex cursor-pointer items-center gap-2 text-slate-700">
                  <input type="checkbox" checked={picked.has(stratKey(s))} onChange={() => toggle(picked, stratKey(s), setPicked)} className="accent-indigo-600" />
                  {describeStrategy(s.strategy, s.rerank)}
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset>
            <legend className="mb-1 text-xs font-semibold tracking-wide text-slate-500 uppercase">Chunking (size / overlap)</legend>
            <div className="flex flex-col gap-1">
              {CHUNKINGS.map((c) => (
                <label key={c.key} className="flex cursor-pointer items-center gap-2 text-slate-700">
                  <input type="checkbox" checked={chunkings.has(c.key)} onChange={() => toggle(chunkings, c.key, setChunkings)} className="accent-pink-600" />
                  {c.label}
                </label>
              ))}
            </div>
            <p className="mt-1 max-w-56 text-xs text-slate-400">Other sizes are tested on a temporary copy of your documents; your stored index is never changed.</p>
          </fieldset>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          {state.running ? (
            <button key="stop" type="button" onClick={stop} className="rounded-lg bg-rose-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-rose-700">
              Stop
            </button>
          ) : (
            <button key="run" type="button" disabled={!configs.length || !runnable.length} onClick={() => run(configs)} className="rounded-lg bg-emerald-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-40">
              Run {configs.length} configuration{configs.length === 1 ? "" : "s"} on {runnable.length} questions
            </button>
          )}
          {state.running && (
            <span className="flex items-center gap-2 text-sm text-slate-500">
              <Spinner tone="emerald" /> {state.results.length}/{state.total} done · {state.status}
            </span>
          )}
          {!state.running && state.totalMs !== undefined && <span className="text-sm text-slate-500">finished in {(state.totalMs / 1000).toFixed(1)} s</span>}
          {!runnable.length && <span className="text-sm text-amber-700">Load the evaluation documents &amp; questions first.</span>}
        </div>
        {state.error && <p className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800">{state.error}</p>}
      </section>

      {/* ---------------------------------------------------------- results */}
      {state.results.length > 0 && (
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <h3 className="mb-1 font-semibold text-slate-800">3 · Results</h3>
          <p className="mb-3 text-xs text-slate-500">
            <b>hit@k</b>: share of questions whose answer is in the top k chunks. <b>MRR</b>: 1 if the answer is ranked 1st, ½ if 2nd, ⅓ if 3rd … 0 if not in the top 10, averaged.
            Best value per column is green.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm" aria-label="evaluation results">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs tracking-wide text-slate-500 uppercase">
                  <th className="py-1.5 pr-3 font-semibold">Configuration</th>
                  <th className="px-2 text-right font-semibold">Chunks</th>
                  <th className="px-2 text-right font-semibold">hit@1</th>
                  <th className="px-2 text-right font-semibold">hit@3</th>
                  <th className="px-2 text-right font-semibold">hit@5</th>
                  <th className="px-2 font-semibold">MRR</th>
                  <th className="pl-2 text-right font-semibold">ms / question</th>
                </tr>
              </thead>
              <tbody>
                {sorted.map((r) => {
                  const s = r.summary;
                  const top = (v: number, b: number) => (v >= b - 1e-9 ? "font-semibold text-emerald-700" : "text-slate-600");
                  return (
                    <tr key={r.id} className="border-b border-slate-100">
                      <td className="py-1.5 pr-3">
                        <span className="font-medium text-slate-800">{describeStrategy(r.strategy, r.rerank)}</span> <span className="text-xs text-slate-400">· {chunkLabel(r)}</span>
                      </td>
                      <td className="px-2 text-right font-mono text-xs text-slate-400">{r.chunks}</td>
                      <td className={`px-2 text-right font-mono ${top(s.hit1, best((x) => x.summary.hit1))}`}>{pct(s.hit1)}</td>
                      <td className={`px-2 text-right font-mono ${top(s.hit3, best((x) => x.summary.hit3))}`}>{pct(s.hit3)}</td>
                      <td className={`px-2 text-right font-mono ${top(s.hit5, best((x) => x.summary.hit5))}`}>{pct(s.hit5)}</td>
                      <td className="px-2">
                        <div className="flex items-center gap-2">
                          <div className="h-2 w-28 rounded-full bg-slate-100">
                            <div className={`h-full rounded-full ${s.mrr >= best((x) => x.summary.mrr) - 1e-9 ? "bg-emerald-500" : "bg-indigo-400"}`} style={{ width: `${s.mrr * 100}%` }} />
                          </div>
                          <span className={`font-mono ${top(s.mrr, best((x) => x.summary.mrr))}`}>{s.mrr.toFixed(3)}</span>
                        </div>
                      </td>
                      <td className="pl-2 text-right font-mono text-xs text-slate-500">{s.avg_ms < 10 ? s.avg_ms.toFixed(1) : Math.round(s.avg_ms)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {notes.length > 0 && (
            <div className="mt-4 rounded-lg border border-indigo-100 bg-indigo-50/50 px-4 py-3">
              <div className="mb-1 text-xs font-semibold tracking-wide text-indigo-700 uppercase">What these numbers say</div>
              <ul className="list-disc space-y-1 pl-5 text-[13px] text-slate-700">
                {notes.map((n, i) => (
                  <li key={i}>{n}</li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {/* ----------------------------------------------------------- matrix */}
      {state.results.length > 0 && (
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="mb-2 flex flex-wrap items-center gap-3">
            <h3 className="font-semibold text-slate-800">4 · Question by question</h3>
            <label className="ml-auto flex cursor-pointer items-center gap-2 text-sm text-slate-600">
              <input type="checkbox" checked={onlyProblems} onChange={(e) => setOnlyProblems(e.target.checked)} className="accent-indigo-600" />
              only questions where some setup didn't rank the answer first
            </label>
          </div>
          <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-slate-500">
            Rank of the correct chunk:
            {[1, 2, 4, 6, null].map((r) => (
              <span key={String(r)} className={`rounded px-1.5 py-0.5 font-mono ${rankTone(r)}`}>
                {r === 1 ? "1st" : r === 2 ? "2–3" : r === 4 ? "4–5" : r === 6 ? "6–10" : "miss"}
              </span>
            ))}
            <span className="text-slate-400">· click a cell for details</span>
          </div>
          <div className="max-h-[28rem] overflow-auto rounded-lg border border-slate-200">
            <table className="text-xs" aria-label="rank of the correct chunk per question and configuration">
              <thead className="sticky top-0 z-10 bg-white">
                <tr>
                  <th className="min-w-64 bg-white p-2 text-left font-semibold text-slate-500">question ({shownIds.length} of {qIds.length})</th>
                  {sorted.map((r) => (
                    <th key={r.id} className="w-20 p-1 align-bottom font-medium text-slate-500" title={label(r)}>
                      <div className="mx-auto h-44 w-6 [writing-mode:vertical-rl] rotate-180 text-left text-[11px] whitespace-nowrap">{label(r)}</div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {shownIds.map((id) => (
                  <tr key={id} className={selectedQ === id ? "bg-indigo-50" : ""}>
                    <td className="cursor-pointer p-2 text-slate-700" onClick={() => setSelectedQ(id)}>
                      {qById.get(id)?.question ?? `question ${id}`}
                    </td>
                    {sorted.map((r) => {
                      const rank = r.rows.find((x) => x.id === id)?.rank ?? null;
                      return (
                        <td key={r.id} className="p-0.5 text-center">
                          <button
                            type="button"
                            onClick={() => setSelectedQ(id)}
                            title={`${label(r)}: ${rank ? `ranked ${rank}` : "not in the top 10"}`}
                            className={`h-6 w-full min-w-9 rounded font-mono ${rankTone(rank)}`}
                          >
                            {rank ?? "✗"}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
                {shownIds.length === 0 && (
                  <tr>
                    <td className="p-4 text-center text-slate-500" colSpan={sorted.length + 1}>
                      Every setup ranked every answer first.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {selectedQ !== undefined && <QuestionDetail q={qById.get(selectedQ)} results={sorted} />}
        </section>
      )}

      {state.results.length > 0 && (
        <p className="text-xs leading-relaxed text-slate-400">
          Read these numbers with care. The questions were written by looking at the documents, so they tend to reuse the documents' words, which flatters keyword search. Real users
          paraphrase more. Small chunk sizes can also lose points unfairly when the answer text is split across two chunks. And with only {qIds.length} questions, a difference of 0.03 is
          one question. Add your own questions above to test what matters to you.
        </p>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------------ */
function QuestionDetail({ q, results }: { q?: EvalQuestion; results: EvalConfigResult[] }) {
  if (!q) return null;
  return (
    <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-4">
      <div className="font-medium text-slate-800">{q.question}</div>
      <div className="mb-3 text-xs text-slate-500">
        The answer is in <b>{q.expected_doc}</b>, in a chunk containing “<b>{q.snippet}</b>”.
      </div>
      <ul className="space-y-1.5">
        {results.map((r) => {
          const row = r.rows.find((x) => x.id === q.id);
          if (!row) return null;
          return (
            <li key={r.id} className="grid grid-cols-[3rem_14rem_1fr] items-baseline gap-3 text-[13px]">
              <span className={`rounded px-1.5 text-center font-mono text-xs ${rankTone(row.rank)}`}>{row.rank ?? "miss"}</span>
              <span className="truncate text-slate-600" title={label(r)}>
                {label(r)}
              </span>
              <span className="min-w-0 truncate text-slate-500" title={row.top?.preview}>
                {row.rank === 1 ? "✓ ranked first" : row.top ? `ranked first instead: ${row.top.document} #${row.top.chunk_index}: ${row.top.preview}` : "nothing retrieved"}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function AddQuestion({ docs, onAdded }: { docs: DocumentSummary[]; onAdded: () => void }) {
  const [question, setQuestion] = useState("");
  const [doc, setDoc] = useState("");
  const [snippet, setSnippet] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const chosen = doc || docs[0]?.name || "";

  const add = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await api.addEvalQuestion({ question, expected_doc: chosen, snippet });
      setQuestion("");
      setSnippet("");
      onAdded();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="mb-1 text-xs font-semibold tracking-wide text-slate-500 uppercase">Add your own question</div>
      <div className="space-y-1.5">
        <input value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="Question" className="w-full rounded border border-slate-300 px-2 py-1 text-sm" />
        <div className="flex gap-1.5">
          <select value={chosen} onChange={(e) => setDoc(e.target.value)} className="min-w-0 flex-1 rounded border border-slate-300 px-1 py-1 text-sm" aria-label="document that answers the question">
            {docs.map((d) => (
              <option key={d.id}>{d.name}</option>
            ))}
          </select>
          <input value={snippet} onChange={(e) => setSnippet(e.target.value)} placeholder="exact text of the answer" className="min-w-0 flex-1 rounded border border-slate-300 px-2 py-1 text-sm" />
          <button type="button" disabled={busy || question.trim().length < 3 || snippet.trim().length < 2 || !chosen} onClick={add} className="rounded bg-slate-800 px-3 py-1 text-sm font-medium text-white hover:bg-slate-900 disabled:opacity-40">
            Add
          </button>
        </div>
        {error && <p className="text-xs text-rose-700">{error}</p>}
      </div>
    </div>
  );
}
