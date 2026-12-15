import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import type { AskParams, AskState } from "../hooks/useAsk";
import type { AppConfig, Hit, Message, Strategy } from "../lib/api";
import { MIN_SCORE } from "../lib/defaults";
import { fmtMs, fmtNum, scoreTone } from "../lib/format";
import { MapPanel } from "./EmbeddingMap";
import { RankChips, RetrievalSettings, RetrieveExplain, describeStrategy } from "./RetrievalSettings";
import { EventLog, Expandable, StepCard, Stepper, VectorBars } from "./ui";

const SUGGESTIONS = [
  "How many PTO days do I get after 6 years?",
  "What does error E-17 mean and how do I fix it?",
  "How long does the Kestrel-7 battery last?",
  "Who is the CEO of Glimmerfield Labs?",
];

interface Props {
  state: AskState;
  config?: AppConfig;
  docCount: number;
  docsKey: string;
  onAsk: (p: AskParams) => void;
  onStop: () => void;
  onOpenHit: (hit: Hit) => void;
}

export function AskView({ state, config, docCount, docsKey, onAsk, onStop, onOpenHit }: Props) {
  const [question, setQuestion] = useState("");
  const [topK, setTopK] = useState(4);
  const [temperature, setTemperature] = useState(0.2);
  const [threshold, setThreshold] = useState(MIN_SCORE);
  const [strategy, setStrategy] = useState<Strategy>("hybrid");
  const [rerank, setRerank] = useState(false);
  const [useRag, setUseRag] = useState(true);
  const [hovered, setHovered] = useState<number | null>(null);

  useEffect(() => {
    if (!config) return;
    setTopK(config.defaults.top_k);
    setTemperature(config.defaults.temperature);
  }, [config]);

  const submit = (e?: FormEvent, q = question) => {
    e?.preventDefault();
    if (!q.trim() || state.running) return;
    setQuestion(q);
    onAsk({ question: q.trim(), top_k: topK, temperature, use_rag: useRag, threshold, strategy, rerank });
  };

  const { status, ms, params } = state;
  const started = !!params;
  const rag = params?.use_rag ?? useRag;
  // citations like [2] count only the chunks that made it into the prompt
  const kept = state.hits.filter((h) => h.kept);
  const openSource = (n: number) => kept[n - 1] && onOpenHit(kept[n - 1]);

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-4">
      {/* ---------------- question + parameters ---------------- */}
      <form onSubmit={submit} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex gap-2">
          <input
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Ask a question about your documents…"
            className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-[15px] outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
          />
          {state.running ? (
            // distinct keys: otherwise React reuses this one DOM <button> for both. Clicking Stop
            // would then re-render it into the submit button before the browser finishes the
            // click, and the click would submit the form (asking the question again).
            <button key="stop" type="button" onClick={onStop} className="rounded-lg bg-rose-600 px-4 font-medium text-white hover:bg-rose-700">
              Stop
            </button>
          ) : (
            <button
              key="ask"
              type="submit"
              disabled={!question.trim()}
              className="rounded-lg bg-indigo-600 px-5 font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Ask
            </button>
          )}
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-slate-600">
          <label className="flex cursor-pointer items-center gap-2" title="Turn off to see what the LLM says without any documents">
            <span
              role="switch"
              aria-checked={useRag}
              onClick={() => setUseRag(!useRag)}
              className={`relative h-5 w-9 rounded-full transition ${useRag ? "bg-indigo-600" : "bg-slate-300"}`}
            >
              <span className={`absolute top-0.5 size-4 rounded-full bg-white shadow transition-all ${useRag ? "left-4.5" : "left-0.5"}`} />
            </span>
            <span className="font-medium">{useRag ? "RAG on" : "RAG off"}</span>
          </label>
          <label className={`flex items-center gap-2 ${useRag ? "" : "opacity-40"}`} title="How many chunks to retrieve and paste into the prompt">
            top-k
            <input type="range" min={1} max={10} value={topK} disabled={!useRag} onChange={(e) => setTopK(+e.target.value)} className="w-24 accent-amber-500" />
            <span className="w-4 font-mono">{topK}</span>
          </label>
          <label className={`flex items-center gap-2 ${useRag ? "" : "opacity-40"}`} title="Chunks scoring below this are dropped before the prompt is built. 0 = keep everything.">
            min score
            <input type="range" min={0} max={0.9} step={0.01} value={threshold} disabled={!useRag} onChange={(e) => setThreshold(+e.target.value)} className="w-24 accent-sky-500" />
            <span className="w-9 font-mono">{threshold === 0 ? "off" : threshold.toFixed(2)}</span>
          </label>
          <label className="flex items-center gap-2" title="0 = always pick the most likely word; higher = more random">
            temperature
            <input type="range" min={0} max={1} step={0.1} value={temperature} onChange={(e) => setTemperature(+e.target.value)} className="w-24 accent-emerald-500" />
            <span className="w-6 font-mono">{temperature.toFixed(1)}</span>
          </label>
        </div>

        <div className="mt-3">
          <RetrievalSettings strategy={strategy} rerank={rerank} disabled={!useRag} onChange={(s) => { setStrategy(s.strategy); setRerank(s.rerank); }} />
        </div>

        {!started && (
          <div className="mt-3 flex flex-wrap gap-2">
            {SUGGESTIONS.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => submit(undefined, s)}
                className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-[13px] text-slate-600 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700"
              >
                {s}
              </button>
            ))}
          </div>
        )}
        {useRag && docCount === 0 && (
          <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
            No documents yet: add files on the left, or click <b>Load samples</b>. Otherwise there's nothing to retrieve.
          </p>
        )}
      </form>

      {!started && <HowItWorks />}

      {started && (
        <>
          <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
            <Stepper
              steps={[
                { key: "embed", label: "Embed question", tone: "violet", status: status.embed, ms: ms.embed },
                { key: "retrieve", label: "Retrieve chunks", tone: "amber", status: status.retrieve, ms: ms.retrieve },
                { key: "augment", label: "Build prompt", tone: "sky", status: status.augment, ms: ms.augment },
                { key: "generate", label: "Generate answer", tone: "emerald", status: status.generate, ms: ms.generate },
              ]}
            />
          </div>

          {!rag && (
            <p className="rounded-lg border border-slate-200 bg-slate-100 px-4 py-2.5 text-sm text-slate-600">
              <b>RAG is off.</b> Steps 1–2 are skipped: the model gets only your question, so any specific facts come from its
              training data or are made up. Ask the same question with RAG on to compare.
            </p>
          )}

          {rag && status.embed !== "pending" && (
            <StepCard
              n={1}
              title="Embed the question"
              tone="violet"
              status={status.embed}
              ms={ms.embed}
              right={state.embed?.model}
              explain={
                <>
                  The embedding model turns the question into a list of numbers (a <i>vector</i>) that captures its meaning.
                  Every chunk was embedded the same way during ingestion, so <b>similar meaning → nearby vectors</b>.
                </>
              }
            >
              {state.embed ? (
                <div className="space-y-3">
                  <div className="text-sm">
                    <span className="mr-2 text-slate-400">input:</span>
                    <QueryText text={state.embed.text} />
                  </div>
                  <VectorBars sample={state.embed.sample} dims={state.embed.dims} />
                </div>
              ) : (
                <Waiting text="embedding…" />
              )}
            </StepCard>
          )}

          {rag && status.retrieve !== "pending" && (
            <StepCard
              n={2}
              title={`Retrieve the top ${params?.top_k} chunks${params?.threshold ? ` · keep score ≥ ${params.threshold.toFixed(2)}` : ""}`}
              tone="amber"
              status={status.retrieve}
              ms={ms.retrieve}
              right={
                params &&
                `${describeStrategy(params.strategy, params.rerank)} · ${Object.entries(state.retrieval?.timings ?? {})
                  .map(([k, v]) => `${k.replace("_ms", "")} ${Math.round(v)} ms`)
                  .join(" · ")}`
              }
              explain={<RetrieveExplain strategy={params?.strategy ?? "vector"} rerank={params?.rerank ?? false} />}
            >
              {state.hits.length ? (
                <div className="space-y-4">
                  <HitList hits={state.hits} threshold={params?.threshold ?? 0} highlighted={hovered} onOpen={onOpenHit} />
                  {status.retrieve === "done" && params && (
                    <div>
                      <div className="mb-1.5 text-xs font-semibold tracking-wide text-slate-500 uppercase">Where the question landed</div>
                      <MapPanel question={params.question} hits={state.hits} refreshKey={docsKey} onOpen={(pt) => { const h = state.hits.find((x) => x.id === pt.id); if (h) onOpenHit(h); }} />
                    </div>
                  )}
                </div>
              ) : status.retrieve === "done" ? (
                <p className="text-sm text-rose-700">No chunks found: the database is empty. Ingest some documents first.</p>
              ) : (
                <Waiting text="searching…" />
              )}
            </StepCard>
          )}

          {status.augment !== "pending" && (
            <StepCard
              n={rag ? 3 : 1}
              title="Build the prompt"
              tone="sky"
              status={status.augment}
              ms={ms.augment}
              right={state.promptChars !== undefined && `${fmtNum(state.promptChars)} chars${state.stats ? ` · ${fmtNum(state.stats.prompt_tokens)} tokens` : ""}`}
              explain={
                rag ? (
                  <>
                    This is the “augmented” in RAG. The retrieved chunks are pasted into the prompt with numbers, and the system
                    message tells the model to answer <b>only</b> from them and cite [n]. This is everything the LLM sees.
                  </>
                ) : (
                  <>Without RAG the prompt is just your question: there's no context to ground the answer.</>
                )
              }
            >
              {state.messages.length ? <PromptView messages={state.messages} /> : <Waiting text="building…" />}
            </StepCard>
          )}

          {status.generate !== "pending" && (
            <StepCard
              n={rag ? 4 : 2}
              title="Generate the answer"
              tone="emerald"
              status={status.generate}
              ms={ms.generate}
              right={state.stats?.model ?? config?.llm_model}
              explain={
                rag && (
                  <>
                    The LLM writes the answer one token at a time; each token arrives as its own SSE event. Hover a citation to
                    see which chunk it points to.
                  </>
                )
              }
            >
              {state.answer ? (
                <AnswerText
                  text={state.answer}
                  streaming={state.running}
                  maxSource={rag ? kept.length : 0}
                  onHover={setHovered}
                  onClick={openSource}
                />
              ) : status.generate === "active" ? (
                <Waiting text="waiting for the first token…" />
              ) : null}
              {state.stats && (
                <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 border-t border-slate-100 pt-2 font-mono text-xs text-slate-500">
                  <span>{state.stats.output_tokens} tokens out</span>
                  {state.stats.tokens_per_sec && <span>{state.stats.tokens_per_sec} tokens/s</span>}
                  <span>{fmtNum(state.stats.prompt_tokens)} tokens in</span>
                  {state.totalMs !== undefined && <span className="ml-auto text-slate-700">total {fmtMs(state.totalMs)}</span>}
                </div>
              )}
            </StepCard>
          )}

          {state.error && (
            <p className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-800">{state.error}</p>
          )}
          <EventLog events={state.events} />
        </>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------- pieces */

function Waiting({ text }: { text: string }) {
  return <p className="animate-pulse text-sm text-slate-400">{text}</p>;
}

/** Shows the task prefix (e.g. "search_query: ") that nomic-embed-text expects. */
function QueryText({ text }: { text: string }) {
  const m = /^(\w+: )(.*)$/s.exec(text);
  if (!m) return <span className="font-mono text-slate-700">“{text}”</span>;
  return (
    <span className="font-mono text-slate-700">
      “<span className="rounded bg-violet-100 px-1 text-violet-700" title="task prefix the embedding model was trained with">{m[1]}</span>
      {m[2]}”
    </span>
  );
}

export function HitList(props: {
  hits: Hit[];
  threshold: number;
  highlighted?: number | null;
  onOpen?: (h: Hit) => void;
  badge?: (h: Hit) => ReactNode;
}) {
  const { hits, threshold, highlighted = null, onOpen, badge } = props;
  let n = 0;
  const keptCount = hits.filter((h) => h.kept).length;
  // show rank chips only when something beyond plain vector search shaped the order
  const rich = hits.some((h) => h.fused_score != null || h.keyword_rank != null || h.rerank_score != null);
  return (
    <div className="space-y-2">
      {keptCount === 0 && (
        <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800">
          Every chunk scored below the minimum of {threshold.toFixed(2)}, so <b>nothing is added to the prompt</b>: the model has to answer without any context.
        </p>
      )}
      <ol className="space-y-2">
        {hits.map((h) => {
          const tone = scoreTone(h.score);
          const rank = h.kept ? ++n : 0;
          return (
            <li
              key={h.id}
              className={`rounded-lg border p-3 transition ${
                !h.kept
                  ? "border-dashed border-slate-300 bg-slate-50 opacity-60"
                  : highlighted === rank
                    ? "border-amber-400 bg-amber-50 ring-2 ring-amber-200"
                    : "border-slate-200"
              }`}
            >
              <div className="mb-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                {h.kept ? (
                  <span className="rounded bg-amber-100 px-1.5 font-mono text-xs font-semibold text-amber-800">[{rank}]</span>
                ) : (
                  <span className="rounded bg-slate-200 px-1.5 text-xs font-semibold text-slate-600">dropped</span>
                )}
                {badge?.(h)}
                <RankChips hit={h} show={rich} />
                <button
                  type="button"
                  onClick={() => onOpen?.(h)}
                  className="truncate text-sm font-medium text-slate-700 hover:text-indigo-600 hover:underline"
                >
                  {h.document}
                </button>
                <span className="text-xs text-slate-400">
                  chunk {h.chunk_index} · chars {h.start_char}–{h.end_char}
                </span>
                {!h.kept && <span className="text-xs text-slate-500">score {h.score.toFixed(3)} is below the minimum {threshold.toFixed(2)}</span>}
                <div className="ml-auto flex w-48 items-center gap-2" title={`similarity ${h.score.toFixed(4)} (${tone.label})`}>
                  <div className="relative h-1.5 flex-1 rounded-full bg-slate-100">
                    <div className={`h-full rounded-full ${tone.bar}`} style={{ width: `${Math.max(0, h.score) * 100}%` }} />
                    {threshold > 0 && <div className="absolute -top-0.5 h-2.5 w-0.5 bg-sky-600" style={{ left: `${threshold * 100}%` }} title={`minimum score ${threshold.toFixed(2)}`} />}
                  </div>
                  <span className={`font-mono text-xs font-semibold ${tone.text}`}>{h.score.toFixed(3)}</span>
                </div>
              </div>
              <Expandable text={h.content} />
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** Highlights the "[n] (source: …)" headers and section labels inside the prompt. */
function PromptLine({ line }: { line: string }) {
  if (/^\[\d+\] \(source: .*\)$/.test(line))
    return <span className="rounded bg-amber-100 px-1 font-semibold text-amber-800">{line}</span>;
  if (/^(Context|Question):/.test(line)) {
    const [label, ...rest] = line.split(":");
    return (
      <>
        <span className="font-bold text-sky-700">{label}:</span>
        {rest.join(":")}
      </>
    );
  }
  return <>{line}</>;
}

function PromptView({ messages }: { messages: Message[] }) {
  const [open, setOpen] = useState(false);
  const long = messages.some((m) => m.content.length > 700);
  return (
    <div className="space-y-3">
      {messages.map((m, i) => (
        <div key={i}>
          <div className="mb-1 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">{m.role} message</div>
          <pre
            className={`overflow-hidden rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-slate-700 ${
              !open && m.content.length > 700 ? "max-h-52" : ""
            }`}
          >
            {m.content.split("\n").map((line, j) => (
              <span key={j}>
                <PromptLine line={line} />
                {"\n"}
              </span>
            ))}
          </pre>
        </div>
      ))}
      {long && (
        <button type="button" onClick={() => setOpen(!open)} className="text-sm font-medium text-sky-700 hover:underline">
          {open ? "Collapse prompt" : "Show the full prompt"}
        </button>
      )}
    </div>
  );
}

/** Renders [n] citations as chips. A citation to a source that doesn't exist is flagged red. */
export function AnswerText(props: {
  text: string;
  streaming: boolean;
  maxSource: number;
  onHover: (n: number | null) => void;
  onClick: (n: number) => void;
}) {
  const { text, streaming, maxSource, onHover, onClick } = props;
  return (
    <p className={`text-[15px] leading-relaxed whitespace-pre-wrap text-slate-800 ${streaming ? "caret" : ""}`}>
      {text.split(/(\[\d+\])/g).map((part, i) => {
        const m = /^\[(\d+)\]$/.exec(part);
        if (!m || maxSource === 0) return <span key={i}>{part}</span>;
        const n = Number(m[1]);
        if (n < 1 || n > maxSource)
          return (
            <span key={i} className="mx-0.5 rounded bg-rose-100 px-1.5 text-xs font-semibold text-rose-700" title="The model cited a source that wasn't in the prompt">
              {n}?
            </span>
          );
        return (
          <button
            key={i}
            type="button"
            onMouseEnter={() => onHover(n)}
            onMouseLeave={() => onHover(null)}
            onClick={() => onClick(n)}
            className="mx-0.5 rounded bg-amber-100 px-1.5 align-baseline text-xs font-semibold text-amber-800 hover:bg-amber-200"
            title={`source [${n}]: click to open it in the document`}
          >
            {n}
          </button>
        );
      })}
    </p>
  );
}

function HowItWorks() {
  const steps = [
    { n: 1, tone: "bg-violet-500", title: "Embed", text: "Your question becomes a vector of 768 numbers." },
    { n: 2, tone: "bg-amber-500", title: "Retrieve", text: "pgvector finds the chunks with the most similar vectors." },
    { n: 3, tone: "bg-sky-500", title: "Augment", text: "Those chunks are pasted into the prompt as numbered context." },
    { n: 4, tone: "bg-emerald-500", title: "Generate", text: "The local LLM answers from that context and cites [n]." },
  ];
  return (
    <div className="grid gap-3 sm:grid-cols-4">
      {steps.map((s) => (
        <div key={s.n} className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="mb-2 flex items-center gap-2">
            <span className={`grid size-6 place-items-center rounded-full text-xs font-semibold text-white ${s.tone}`}>{s.n}</span>
            <span className="font-semibold text-slate-800">{s.title}</span>
          </div>
          <p className="text-[13px] leading-relaxed text-slate-500">{s.text}</p>
        </div>
      ))}
    </div>
  );
}
