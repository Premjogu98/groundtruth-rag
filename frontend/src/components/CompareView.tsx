import { useEffect, useState, type FormEvent } from "react";
import { useAsk, type AskState } from "../hooks/useAsk";
import type { AppConfig, Hit, Strategy } from "../lib/api";
import { RetrievalSettings } from "./RetrievalSettings";
import { MIN_SCORE } from "../lib/defaults";
import { fmtMs, fmtNum } from "../lib/format";
import { AnswerText, HitList } from "./AskView";
import { Spinner } from "./ui";

const EXAMPLES = [
  "How many PTO days do I get after 6 years?",
  "How long does the Kestrel-7 battery last at a 60-minute interval?",
  "What is the home-office budget for new employees?",
];

function Column(props: {
  title: string;
  sub: string;
  tone: string;
  state: AskState;
  rag: boolean;
  threshold: number;
  onOpenHit: (h: Hit) => void;
}) {
  const { title, sub, tone, state, rag, threshold, onOpenHit } = props;
  const started = !!state.params;
  const kept = state.hits.filter((h) => h.kept);
  return (
    <section className="flex min-w-0 flex-col rounded-xl border border-slate-200 bg-white shadow-sm">
      <header className={`flex items-center gap-2 rounded-t-xl border-b border-slate-100 px-4 py-2.5 ${tone}`}>
        <h3 className="font-semibold text-slate-800">{title}</h3>
        <span className="text-xs text-slate-500">{sub}</span>
        {state.running && <Spinner />}
        {state.totalMs !== undefined && <span className="ml-auto rounded bg-white/70 px-1.5 py-0.5 font-mono text-xs text-slate-600">{fmtMs(state.totalMs)}</span>}
      </header>
      <div className="flex-1 space-y-4 p-4">
        {!started && <p className="text-sm text-slate-400">Waiting for a question…</p>}
        {started && rag && (
          <div>
            <div className="mb-1.5 text-xs font-semibold tracking-wide text-slate-500 uppercase">
              Retrieved context {state.status.retrieve === "active" || state.status.embed === "active" ? <Spinner tone="amber" /> : null}
            </div>
            {state.hits.length > 0 && <HitList hits={state.hits} threshold={threshold} onOpen={onOpenHit} />}
          </div>
        )}
        {started && !rag && (
          <p className="rounded-lg bg-slate-100 px-3 py-2 text-[13px] text-slate-600">
            No retrieval. The model only has the question and whatever it memorised during training.
          </p>
        )}
        {started && (
          <div>
            <div className="mb-1.5 text-xs font-semibold tracking-wide text-slate-500 uppercase">Answer</div>
            {state.answer ? (
              <AnswerText text={state.answer} streaming={state.running} maxSource={rag ? kept.length : 0} onHover={() => undefined} onClick={(n) => kept[n - 1] && onOpenHit(kept[n - 1])} />
            ) : state.error ? null : (
              <p className="animate-pulse text-sm text-slate-400">waiting for the first token…</p>
            )}
            {state.error && <p className="mt-2 rounded bg-rose-50 px-3 py-2 text-sm text-rose-800">{state.error}</p>}
          </div>
        )}
      </div>
      {state.stats && (
        <footer className="flex flex-wrap gap-x-4 border-t border-slate-100 px-4 py-2 font-mono text-xs text-slate-500">
          <span>{fmtNum(state.stats.prompt_tokens)} tokens in</span>
          <span>{state.stats.output_tokens} tokens out</span>
          {state.stats.tokens_per_sec && <span>{state.stats.tokens_per_sec} tok/s</span>}
        </footer>
      )}
    </section>
  );
}

export function CompareView(props: { config?: AppConfig; docCount: number; onOpenHit: (h: Hit) => void }) {
  const { config, docCount, onOpenHit } = props;
  const without = useAsk();
  const withRag = useAsk();
  const [question, setQuestion] = useState("");
  const [topK, setTopK] = useState(4);
  const [threshold, setThreshold] = useState(MIN_SCORE);
  const [temperature, setTemperature] = useState(0.2);
  const [strategy, setStrategy] = useState<Strategy>("hybrid");
  const [rerank, setRerank] = useState(false);

  useEffect(() => {
    if (!config) return;
    setTopK(config.defaults.top_k);
    setTemperature(config.defaults.temperature);
  }, [config]);

  const running = without.state.running || withRag.state.running;
  const run = (e?: FormEvent, q = question) => {
    e?.preventDefault();
    if (!q.trim() || running) return;
    setQuestion(q);
    const base = { question: q.trim(), top_k: topK, temperature, threshold, strategy, rerank };
    // both requests start at the same moment; the two columns stream side by side
    withRag.ask({ ...base, use_rag: true });
    without.ask({ ...base, use_rag: false });
  };
  const stop = () => {
    without.stop();
    withRag.stop();
  };

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4">
      <form onSubmit={run} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex gap-2">
          <input
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Ask once: get the answer with and without your documents…"
            className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-[15px] outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
          />
          {running ? (
            <button key="stop" type="button" onClick={stop} className="rounded-lg bg-rose-600 px-4 font-medium text-white hover:bg-rose-700">
              Stop
            </button>
          ) : (
            <button key="go" type="submit" disabled={!question.trim()} className="rounded-lg bg-indigo-600 px-5 font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-40">
              Compare
            </button>
          )}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-slate-600">
          <label className="flex items-center gap-2">
            top-k
            <input type="range" min={1} max={10} value={topK} onChange={(e) => setTopK(+e.target.value)} className="w-24 accent-amber-500" />
            <span className="w-4 font-mono">{topK}</span>
          </label>
          <label className="flex items-center gap-2">
            min score
            <input type="range" min={0} max={0.9} step={0.01} value={threshold} onChange={(e) => setThreshold(+e.target.value)} className="w-24 accent-sky-500" />
            <span className="w-9 font-mono">{threshold === 0 ? "off" : threshold.toFixed(2)}</span>
          </label>
          <label className="flex items-center gap-2">
            temperature
            <input type="range" min={0} max={1} step={0.1} value={temperature} onChange={(e) => setTemperature(+e.target.value)} className="w-24 accent-emerald-500" />
            <span className="w-6 font-mono">{temperature.toFixed(1)}</span>
          </label>
        </div>
        <div className="mt-3">
          <RetrievalSettings strategy={strategy} rerank={rerank} onChange={(s) => { setStrategy(s.strategy); setRerank(s.rerank); }} />
        </div>
        {!withRag.state.params && (
          <div className="mt-3 flex flex-wrap gap-2">
            {EXAMPLES.map((s) => (
              <button key={s} type="button" onClick={() => run(undefined, s)} className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-[13px] text-slate-600 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700">
                {s}
              </button>
            ))}
          </div>
        )}
        {docCount === 0 && <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">No documents yet: click <b>Load samples</b> first, or the right column has nothing to retrieve.</p>}
      </form>

      <div className="grid gap-4 lg:grid-cols-2">
        <Column title="Without RAG" sub="the model alone" tone="bg-slate-50" state={without.state} rag={false} threshold={threshold} onOpenHit={onOpenHit} />
        <Column title="With RAG" sub="retrieved chunks in the prompt" tone="bg-emerald-50" state={withRag.state} rag threshold={threshold} onOpenHit={onOpenHit} />
      </div>
      {!withRag.state.params && (
        <p className="text-center text-[13px] text-slate-500">
          The left column is what an LLM says from memory alone: fluent, confident, and invented for anything private. The right column is grounded in your documents.
        </p>
      )}
    </div>
  );
}
