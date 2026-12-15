/**
 * The 3D simulation: 11 steps from "upload a document" to "answer with sources",
 * driven by the real backend (Ollama embeddings, pgvector search, a local LLM).
 *
 * Every 3D object's position is a function of the current step, so going forward
 * and back both animate (CSS transitions do the motion).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, type AppConfig, type Hit, type Strategy } from "../lib/api";
import { World3D, answerWords, wordsArrived } from "./world3d";
import { MIN_SCORE, TOP_K, useSimulation, type SimAnswer, type SimDoc } from "./useSimulation";
import { askBody, DEFAULTS, effective, useSimSettings, type SimSettings } from "./settings";
import { DevPanel } from "./DevPanel";
import { LabMenu, ScenarioBanner } from "./DevExtras";
import { brokenSettings, chunkingDiffers, fixedSettings, type Scenario } from "./lab";
import { LessonCard, LessonMenu, LessonsButton, type ActiveLesson } from "./LessonPanel";
import { LESSONS, loadDone, saveDone, toAttempt, type Lesson } from "./lessons";
import { getMode, setMode, useMode, type Mode } from "../lib/mode";
import { Glossary, GlossaryButton, useVisited } from "./glossary";
import "./sim.css";


const QUESTIONS: Record<string, string[]> = {
  "aurora-cloud-employee-handbook.md": [
    "How many vacation days do I get?",
    "What is the hotel limit in London?",
    "What does AC-350 mean?",
    "Can I work from another country?",
    "What is the capital of France?",
  ],
  "glimmerfield-handbook.md": [
    "How many PTO days after 6 years?",
    "What is the home-office budget?",
    "How does the on-call rotation work?",
    "What is the capital of France?",
  ],
  "kestrel-7-sensor-manual.md": [
    "What does error E-17 mean?",
    "How long does the battery last?",
    "How do I install the sensor?",
    "What is the capital of France?",
  ],
};
const MAX_TILES = 36;
const GENERIC_QUESTIONS = ["What is this document about?", "What is the capital of France?"];

interface Step {
  phase: 1 | 2;
  name: string;
  title: string;
  story: ReactNode;
  hood: ReactNode;
}

const STEPS: Step[] = [
  {
    phase: 1, name: "Upload",
    title: "You give the system a document",
    story: <>Everything starts with your own documents: a handbook, a policy, a manual. Upload a <b>.txt</b>, <b>.md</b> or <b>.pdf</b> file, or pick one of the samples. The samples describe made-up companies that no AI has ever seen, so the only way to answer about them is to read them.</>,
    hood: <>The file is sent to the FastAPI backend (<code>POST /api/ingest</code>). The backend streams back one event per step (Server-Sent Events), and this page replays them for you, step by step.</>,
  },
  {
    phase: 1, name: "Read",
    title: "The parser pulls out the plain text",
    story: <>A computer can't "see" a file the way you do. First, a <b>parser</b> extracts just the words: no fonts, no layout, only text.</>,
    hood: <><code>rag/parser.py</code> reads .txt and .md directly and uses <code>pypdf</code> for PDFs. Whitespace is cleaned up so chunks don't waste space.</>,
  },
  {
    phase: 1, name: "Chunk",
    title: "The text is cut into bite-size chunks",
    story: <>A whole document is too much to search at once, so it is cut into small pieces called <b>chunks</b>. Later, the system only needs to find the few pieces that matter for a question.</>,
    hood: <><code>rag/chunker.py</code> uses a sliding window: up to 800 characters per chunk, with 150 characters shared between neighbours (the <b>overlap</b>) so a fact near a cut still appears whole in one chunk. It snaps to paragraph and sentence boundaries where it can. Too small and facts get split; too big and each chunk mixes topics. In Advanced mode you can try fixed and sentence chunking and see every boundary.</>,
  },
  {
    phase: 1, name: "Embed",
    title: "Each chunk becomes a list of numbers",
    story: <>Computers compare numbers, not words. The <b>embedding model</b> reads each chunk and turns it into a long list of numbers, a kind of <b>meaning fingerprint</b>. Chunks about similar things get similar fingerprints. The bars on each card are the real first 12 numbers.</>,
    hood: <><code>nomic-embed-text</code> runs locally in Ollama on your GPU and outputs 768 numbers per chunk (its <b>dimensions</b>). Chunks are sent in batches of 32. This model puts the most important information first, so search can use only the first 256 numbers for a smaller, slightly less precise index (Advanced mode).</>,
  },
  {
    phase: 1, name: "Store",
    title: "The fingerprints are filed in a vector database",
    story: <>Each fingerprint becomes a <b>point in space</b>. Chunks about the same topic land near each other. Your document's chunks are <b>red</b>; the other colours are chunks from other documents already in the database (see the legend). This is built <b>once</b>; after that it can answer any number of questions.</>,
    hood: <>PostgreSQL with the <code>pgvector</code> extension stores each vector next to its text, with an HNSW index for fast nearest-neighbour search. The cube shows a PCA projection of 768 dimensions down to 3, so positions are approximate.</>,
  },
  {
    phase: 2, name: "Ask",
    title: "Someone asks a question",
    story: <>The library is ready. Type a question the way any person would, or pick one. Try one the document <b>can't</b> answer too, and see what an honest system does.</>,
    hood: <>From here on, everything happens every time someone asks something. The document is never processed again. Advanced mode can first let the LLM <b>rewrite</b> the question into a search query, or write a made-up answer to search with (<b>HyDE</b>).</>,
  },
  {
    phase: 2, name: "Embed Q",
    title: "The question gets a fingerprint too",
    story: <>The question goes through the <b>same embedding model</b> as the chunks, so its fingerprint can be compared with every chunk in the library.</>,
    hood: <>Fingerprints from different models are not comparable, so the model must match. nomic-embed-text also expects a task prefix: <code>search_document:</code> for chunks, <code>search_query:</code> for questions.</>,
  },
  {
    phase: 2, name: "Search",
    title: "Find the closest chunks",
    story: <>The question lands in the library as a glowing point. With the default <b>hybrid</b> search, two searches run: one by <b>meaning</b> (the closest fingerprints) and one by <b>exact words</b>, which catches codes and names that meaning-search misses. Their rankings are merged, and the best <b>{TOP_K}</b> chunks are picked. Gold lines go to chunks good enough to use; grey lines go to chunks below the minimum score, which are dropped.</>,
    hood: <>This is <b>hybrid search</b>, the default. Meaning: cosine similarity in pgvector (1.0 = same direction). Words: BM25, which rewards chunks containing the question's rarer words. The two rankings are merged with Reciprocal Rank Fusion. Chunks with cosine under {MIN_SCORE} never reach the model. Advanced mode adds a reranker, MMR (fewer near-duplicate chunks), a document filter, A/B comparison and a score for how often search finds the right chunk.</>,
  },
  {
    phase: 2, name: "Augment",
    title: "Build the prompt: rules + chunks + question",
    story: <>The chosen chunks are pasted into a note for the AI, together with the question and a few rules: <b>answer only from these pieces</b>, cite them, and say <b>"I don't know"</b> if the answer isn't there. This is the "Augmented" in RAG.</>,
    hood: <>The data below shows the exact messages sent to the model (<code>rag/prompt.py</code>). The model's own memory is not trusted for facts. The model can only read a limited amount at once (its <b>context window</b>, 8,192 tokens here), so more chunks are not always better: Advanced mode shows how full the window is.</>,
  },
  {
    phase: 2, name: "Generate",
    title: "The language model writes the answer",
    story: <>The <b>LLM</b> (large language model) reads the note and writes an answer word by word, like a student in an open-book exam.</>,
    hood: <><code>llama3.2:3b</code> runs locally in Ollama. Its output streams back token by token through the same event stream, so you can watch it write.</>,
  },
  {
    phase: 2, name: "Answer",
    title: "The answer comes back, with sources",
    story: <>You get an answer plus the numbers of the chunks it came from, so you can check it yourself. If nothing relevant was found, an honest system says so instead of making something up.</>,
    hood: <>Citations are what make RAG trustworthy. If an answer is wrong, the steps above show where it failed: a missed chunk in Search, or a model that ignored its rules in Generate. Advanced mode checks each sentence against the chunk it cites, and its Failure lab breaks the pipeline on purpose so you can see each kind of failure.</>,
  },
];

/* ------------------------------------------------------------------ helpers -- */

const fmt = (n: number) => n.toLocaleString();
const tokensOf = (chars: number) => Math.round(chars / 4);
const isIdk = (t: string) => /i don.?t know/i.test(t);

function Kv({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="kv">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Waiting({ what }: { what: string }) {
  return (
    <p className="muted waiting">
      <span className="spinner" /> {what}
    </p>
  );
}

function Vec({ id, nums, dims }: { id: string; nums: number[]; dims: number }) {
  return (
    <div className="vec">
      <span className="id">{id}</span>
      <code>
        [{nums.slice(0, 6).map((v) => v.toFixed(3)).join(", ")}, … {fmt(dims - 6)} more]
      </code>
    </div>
  );
}

/** Answer text with [n] turned into citation chips. */
function Cited({ text, hits }: { text: string; hits: Hit[] }) {
  const parts = text.split(/(\[\d+\])/g);
  return (
    <>
      {parts.map((p, i) => {
        const m = p.match(/^\[(\d+)\]$/);
        if (!m) return <span key={i}>{p}</span>;
        const h = hits[Number(m[1]) - 1];
        return (
          <span key={i} className="cite" title={h ? `${h.document} · chunk ${h.chunk_index}` : "unknown source"}>
            {m[1]}
          </span>
        );
      })}
    </>
  );
}

/** One line, big and readable over the 3D view: what you are looking at right now, with real numbers. */
function caption(step: number, doc?: SimDoc, answer?: SimAnswer): ReactNode {
  const n = doc?.chunks.length ?? 0;
  const kept = (answer?.hits ?? []).filter((h) => h.kept).length;
  switch (step) {
    case 0: return doc?.documentId != null ? <><b>{doc.name}</b> is on the desk. Click the page to read it.</> : <>Pick a sample or drop a file to start. <span className="muted">Drag to look around, scroll to zoom.</span></>;
    case 1: return <>The parser pulls out <b>{fmt(doc?.chars ?? 0)} characters</b> of plain text.</>;
    case 2: return <>Cut into <b>{n} chunks</b>. Click any card to read it.</>;
    case 3: return <>Each card gets <b>{doc?.embed?.dims ?? 768} numbers</b>. The bars are the real first 12.</>;
    case 4: return <><b>{n} points</b> stored. Close points = similar meaning. <span className="muted">Drag to look around.</span></>;
    case 5: return <>Ask a question below.</>;
    case 6: return <>"{answer?.question}" becomes {answer?.embed?.dims ?? 768} numbers too.</>;
    case 7: return <>{answer?.strategy === "hybrid" ? <><b>Hybrid search</b> (meaning + exact words) finds the </> : <>The question (red) finds its </>}<b>{answer?.topK ?? TOP_K} best</b> chunks. <b>{kept}</b> are close enough (gold).</>;
    case 8: return <>Rules + {kept} chunk{kept === 1 ? "" : "s"} + the question go on one note.</>;
    case 9: return <>{answer?.stats?.model ?? "The LLM"} writes the answer word by word.</>;
    default:
      if (!answer?.answer) return <>The answer arrives.</>;
      return isIdk(answer.answer) ? (
        <>Done in <b>{fmt(Math.round(answer.ms.total ?? 0))} ms</b>. The context didn't contain the answer, so it said so.</>
      ) : (
        <>Done in <b>{fmt(Math.round(answer.ms.total ?? 0))} ms</b>, with sources.</>
      );
  }
}

/* ------------------------------------------------------------------ the view -- */

type PanelTab = "explain" | "data" | "dev";
const PANEL_TABS: { k: PanelTab; label: string }[] = [
  { k: "explain", label: "Explain" },
  { k: "data", label: "Data" },
  { k: "dev", label: "Developer" },
];
const TAB_KEY = "groundtruth-rag:sim-tab";
const WIDTH_KEY = "groundtruth-rag:sim-panel-width";
/** your own settings and mode while a lesson borrows them; in storage, so a refresh can't lose them */
const BEFORE_KEY = "groundtruth-rag:lesson-before";
type Before = { settings: SimSettings; mode: Mode };
const loadBefore = (): Before | undefined => {
  try {
    return JSON.parse(localStorage.getItem(BEFORE_KEY) ?? "null") ?? undefined;
  } catch {
    return undefined;
  }
};

export function SimView({ active = true, config, onChanged }: { active?: boolean; config?: AppConfig; onChanged: () => void }) {
  const sim = useSimulation();
  const { doc, answer } = sim;
  const [step, setStep] = useState(0);
  const [auto, setAuto] = useState(false);
  const [samples, setSamples] = useState<string[]>([]);
  const [reading, setReading] = useState(false);
  const [codex, setCodex] = useState(false);
  const [picked, setPicked] = useState<number>();
  const storyRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const pickFile = useCallback(() => fileRef.current?.click(), []);
  // the side panel: one scroll area with three views, and a width you can drag
  const [tab, setTab] = useState<PanelTab>(() => (localStorage.getItem(TAB_KEY) as PanelTab) || "explain");
  const pickTab = useCallback((t: PanelTab) => {
    setTab(t);
    localStorage.setItem(TAB_KEY, t);
  }, []);
  const [panelW, setPanelW] = useState<number | undefined>(() => Number(localStorage.getItem(WIDTH_KEY)) || undefined);
  const savePanelW = useCallback((w?: number) => {
    setPanelW(w);
    if (w) localStorage.setItem(WIDTH_KEY, String(w));
    else localStorage.removeItem(WIDTH_KEY);
  }, []);
  const startResize = useCallback(
    (e: React.PointerEvent) => {
      e.preventDefault();
      const move = (ev: PointerEvent) => savePanelW(Math.round(Math.min(Math.max(window.innerWidth - ev.clientX, 340), window.innerWidth * 0.65)));
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    },
    [savePanelW],
  );
  useEffect(() => {
    storyRef.current?.scrollTo({ top: 0 });
  }, [step, tab]);
  // on narrow screens the step bar scrolls: keep the current step in view
  useEffect(() => {
    document.querySelector(".steps__pill.is-now")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [step]);
  const closePicked = useCallback(() => setPicked(undefined), []);
  const closeReader = useCallback(() => setReading(false), []);
  const closeCodex = useCallback(() => setCodex(false), []);

  useEffect(() => {
    api.samples().then(setSamples, () => setSamples([]));
  }, []);

  // the sidebar's document list changes once a document is stored
  const stored = doc?.documentId;
  useEffect(() => {
    if (stored != null) onChanged();
  }, [stored, onChanged]);

  const docReady = !!doc && !doc.running && !doc.error && doc.documentId != null;
  const seen = useVisited(step);
  const openReader = useCallback(() => setReading(true), []);
  const canEnter = (i: number) => i === 0 || (docReady && (i <= 5 || !!answer));
  const nextOk = step < STEPS.length - 1 && canEnter(step + 1);

  const go = (i: number) => {
    if (i >= 0 && i < STEPS.length && canEnter(i)) setStep(i);
  };

  // keyboard: ← →
  const goRef = useRef(go);
  goRef.current = go;
  const stepRef = useRef(step);
  stepRef.current = step;
  const activeRef = useRef(active);
  activeRef.current = active;
  const pickedRef = useRef(picked);
  pickedRef.current = picked;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!activeRef.current || pickedRef.current != null || (e.target instanceof Element && e.target.closest("input, textarea, select"))) return;
      if (e.key === "ArrowRight") goRef.current(stepRef.current + 1);
      if (e.key === "ArrowLeft") goRef.current(stepRef.current - 1);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // auto-play
  useEffect(() => {
    if (!auto || !nextOk || !active) return;
    const t = setTimeout(() => setStep((s) => s + 1), 6000);
    return () => clearTimeout(t);
  }, [auto, nextOk, step, active]);

  const s = STEPS[step];

  const mode = useMode();
  const advanced = mode === "advanced";
  const [settings, setSettings, resetSettings] = useSimSettings();
  const eff = effective(settings, advanced);
  const strategy = settings.strategy;
  const pickStrategy = (v: Strategy) => setSettings({ strategy: v });
  // failure-mode lab: load the scenario's document with the broken settings, ask, show why, then fix
  const [labOpen, setLabOpen] = useState(false);
  const [lab, setLab] = useState<{ sc: Scenario; phase: "loading" | "broken" | "fixing" | "fixed" }>();
  const runScenario = async (sc: Scenario) => {
    setLabOpen(false);
    endLesson();
    const s = brokenSettings(sc);
    setLab({ sc, phase: "loading" });
    setSettings(s);
    await sim.useSample(sc.doc, s);
    setStep(5);
    await sim.ask(sc.question, s);
    setStep(sc.step);
    setLab({ sc, phase: "broken" });
  };
  const fixScenario = async () => {
    if (!lab || !doc) return;
    const s = fixedSettings(lab.sc);
    setLab({ ...lab, phase: "fixing" });
    setSettings(s);
    if (chunkingDiffers(s, doc)) {
      setStep(2);
      await sim.rechunk(s);
    }
    await sim.ask(lab.sc.question, s);
    setStep(lab.sc.step);
    setLab({ ...lab, phase: "fixed" });
  };

  // guided lessons: borrow the settings, set up a run with a problem, and collect every run you make
  const [lessonsOpen, setLessonsOpen] = useState(false);
  const [lessonsDone, setLessonsDone] = useState(loadDone);
  const [lesson, setLesson] = useState<ActiveLesson>();
  const lessonRun = useRef(0); // a newer start or an exit makes an unfinished setup stop
  const restoreBefore = useCallback(() => {
    const before = loadBefore();
    localStorage.removeItem(BEFORE_KEY);
    if (!before) return;
    setSettings(before.settings);
    setMode(before.mode);
    return before;
  }, [setSettings]);
  useEffect(() => void restoreBefore(), [restoreBefore]); // the page was refreshed in the middle of a lesson

  const endLesson = () => {
    lessonRun.current++;
    setLesson(undefined);
    return restoreBefore();
  };
  const startLesson = async (l: Lesson) => {
    const run = ++lessonRun.current;
    setLessonsOpen(false);
    setLab(undefined);
    if (!loadBefore()) localStorage.setItem(BEFORE_KEY, JSON.stringify({ settings, mode: getMode() } satisfies Before));
    setMode("advanced"); // the controls a lesson needs are in the Developer tab
    const s: SimSettings = { ...DEFAULTS, docFilter: [l.doc], ...l.setup };
    setSettings(s);
    setAuto(false);
    setLesson({ lesson: l, phase: "loading", attempts: [] });
    setStep(0);
    const stored = await sim.useSample(l.doc, s);
    if (run !== lessonRun.current) return;
    if (!stored) return setLesson({ lesson: l, phase: "error", attempts: [] });
    setStep(7);
    pickTab("dev");
    const answered = await sim.ask(l.question, s);
    if (run !== lessonRun.current) return;
    setLesson((cur) => cur && { ...cur, phase: answered ? "ready" : "error" });
  };
  const exitLesson = () => {
    const before = endLesson();
    // don't leave the document chunked the lesson's way: the other tabs search it too
    const want = before && effective(before.settings, before.mode === "advanced");
    if (want && docReady && doc && chunkingDiffers(want, doc)) {
      setStep(2);
      sim.rechunk(want);
    }
  };
  const runLesson = async (q: string) => {
    const run = lessonRun.current;
    if (doc && chunkingDiffers(settings, doc)) {
      setStep(2);
      if (!(await sim.rechunk(settings)) || run !== lessonRun.current) return;
    }
    setStep(7);
    sim.ask(q, settings);
  };
  // count a run once its prompt is built: everything the goals look at is known by then
  const counted = lesson && answer?.promptChars != null && doc?.name === lesson.lesson.doc ? answer.request : undefined;
  const countedRef = useRef<typeof counted>(undefined);
  useEffect(() => {
    if (!counted || countedRef.current === counted || !answer || !doc) return;
    countedRef.current = counted;
    setLesson((cur) => cur && { ...cur, attempts: [...cur.attempts, toAttempt(answer, doc)] });
  }, [counted, answer, doc]);
  const nextLesson = lesson && LESSONS[LESSONS.indexOf(lesson.lesson) + 1];

  const ask = (q: string) => {
    const question = q.trim();
    if (!question) return;
    sim.ask(question, eff);
    setStep(6);
  };
  const view: PanelTab = tab === "dev" && !advanced ? "explain" : tab;
  const action = step === 0 || step === 5 || step === 10 ? (
    <>
        {step === 0 && <UploadAction doc={doc} samples={samples} config={config} onFile={(f) => sim.upload(f, eff)} onSample={(n) => sim.useSample(n, eff)} inputRef={fileRef} />}
        {step === 5 && <AskAction doc={doc} current={answer?.question} onAsk={ask} strategy={strategy} onStrategy={pickStrategy} />}
        {step === 10 && (
          <div className="chips">
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => {
                sim.clearAnswer();
                setStep(5);
              }}
            >
              Ask another question
            </button>
            <button type="button" className="btn btn--ghost" onClick={() => setStep(0)}>
              Upload a different document
            </button>
            {!lesson && (
              <button type="button" className="btn btn--ghost" onClick={() => setLessonsOpen(true)}>
                Try a lesson
              </button>
            )}
          </div>
        )}
    </>
  ) : null;


  return (
    <div className="sim">
      <nav className="steps" aria-label="Simulation steps">
        {STEPS.map((st, i) => (
          <span key={st.name} className="contents">
            {i === 5 && <span className="steps__sep">|</span>}
            <button
              type="button"
              className={`steps__pill ${i === step ? "is-now" : i < step ? "is-done" : ""}`}
              disabled={!canEnter(i)}
              aria-current={i === step ? "step" : undefined}
              onClick={() => go(i)}
            >
              <b>{i < step ? "✓" : i + 1}</b> {st.name}
            </button>
          </span>
        ))}
        <LessonsButton done={lessonsDone} onOpen={() => setLessonsOpen(true)} />
        <GlossaryButton seen={seen} onOpen={() => setCodex(true)} />
        <div className="steps__bar" aria-hidden="true">
          <i style={{ width: `${((step + 1) / STEPS.length) * 100}%` }} />
        </div>
      </nav>

      <div className="stage">
        <World3D active={active} step={step} doc={doc} answer={answer} chat={<Chat step={step} answer={answer} />} onOpenDoc={openReader} onPickFile={pickFile} onPickChunk={setPicked} picked={picked} />
        {reading && doc?.text != null && <Reader doc={doc} onClosed={closeReader} />}
        {codex && <Glossary seen={seen} doc={doc} answer={answer} onClose={closeCodex} />}
        {picked != null && doc?.chunks[picked] && <ChunkViewer doc={doc} answer={answer} index={picked} onGo={setPicked} onClose={closePicked} />}
        <div key={step} className="caption">
          <b>{step + 1}</b>
          <span>{caption(step, doc, answer)}</span>
        </div>
        <div className="hud">
          <span key={s.phase} className={`hud__phase hud__phase--${s.phase}`}>
            {s.phase === 1 ? "Phase 1 · Indexing the document (runs once)" : "Phase 2 · Answering a question (runs per query)"}
          </span>
          <span className="hud__hint">Drag to orbit · scroll / pinch / + − to zoom · double-click to reset · ← → steps</span>
        </div>
      </div>

      <section className="panel" aria-live="polite" style={{ width: panelW ? `${panelW}px` : undefined }}>
        <div
          className="panel__grip"
          role="separator"
          aria-orientation="vertical"
          aria-label="Drag to resize the panel"
          title="Drag to resize · double-click to reset"
          onPointerDown={startResize}
          onDoubleClick={() => savePanelW(undefined)}
        />
        {step >= 6 && answer && (
          <div className="qbar" title={answer.question}>
            <span>Your question</span>
            <b>{answer.question}</b>
          </div>
        )}
        <div className="ptabs" role="tablist" aria-label="Panel view">
          {PANEL_TABS.filter((t) => t.k !== "dev" || advanced).map((t) => (
            <button key={t.k} type="button" role="tab" aria-selected={view === t.k} className={view === t.k ? "is-on" : ""} onClick={() => pickTab(t.k)}>
              {t.label}
            </button>
          ))}
        </div>
        <div className="panel__scroll" ref={storyRef}>
          {lesson && (
            <LessonCard
              key={lesson.lesson.id}
              active={lesson}
              busy={!!(doc?.running || answer?.running)}
              onControl={() => {
                setStep(lesson.lesson.control.step);
                pickTab(lesson.lesson.runs.length ? "dev" : "explain");
              }}
              onRun={runLesson}
              onDone={() => {
                const done = [...new Set([...lessonsDone, lesson.lesson.id])];
                setLessonsDone(done);
                saveDone(done);
              }}
              onNext={nextLesson && (() => startLesson(nextLesson))}
              onRetry={() => startLesson(lesson.lesson)}
              onExit={exitLesson}
            />
          )}
          {/* what this step asks you to do stays in reach whichever view is open */}
          {view !== "explain" && action && <div className="ptab__action">{action}</div>}
          <div className="ptab" hidden={view !== "explain"}>
            <div key={step} className="enter">
              <div className="panel__kicker">
                Step {step + 1} of {STEPS.length} · {s.phase === 1 ? "Preparing the document" : "Answering the question"}
              </div>
              <h1>{s.title}</h1>
              <p>{s.story}</p>
              <details className="hood">
                <summary>Under the hood</summary>
                <p>{s.hood}</p>
              </details>
            </div>
            {view === "explain" && action}
            {step > 0 && step !== 5 && (
              <button type="button" className="ptab__more" onClick={() => pickTab("data")}>
                See the real data for this step →
              </button>
            )}
          </div>

          <div className="ptab panel__data" hidden={view !== "data"}>
            <div className="panel__kicker">What the computer sees · step {step + 1}</div>
            <div key={step} className="enter enter--late">
              <Inspector step={step} doc={doc} answer={answer} />
            </div>
          </div>

          {advanced && active && (
            <div className="ptab" hidden={view !== "dev"}>
              {lab && <ScenarioBanner sc={lab.sc} phase={lab.phase} onFix={fixScenario} onClose={() => setLab(undefined)} />}
              <DevPanel
                step={step}
                settings={settings}
                onChange={setSettings}
                onReset={() => {
                  resetSettings();
                  // also redo what is on screen, so the reset is visible: re-chunk the document
                  // (indexing steps) or re-ask the question (question steps) with the defaults
                  if (step <= 4 && docReady && doc && (doc.chunkSize !== DEFAULTS.chunkSize || doc.overlap !== DEFAULTS.overlap || (doc.chunkMode ?? "smart") !== DEFAULTS.chunkMode)) {
                    sim.rechunk(DEFAULTS);
                    return "Settings reset. Re-chunking the document with the defaults…";
                  }
                  if (step >= 6 && answer && JSON.stringify(answer.request) !== JSON.stringify(askBody(answer.question, DEFAULTS))) {
                    sim.ask(answer.question, DEFAULTS);
                    return "Settings reset. Re-running the question with the defaults…";
                  }
                  return "Settings reset to the defaults.";
                }}
                doc={doc}
                answer={answer}
                config={config}
                onRechunk={() => sim.rechunk(settings)}
                onRerun={() => answer && sim.ask(answer.question, settings)}
                onApply={(s) => setSettings(s)}
                onLab={() => setLabOpen(true)}
              />
            </div>
          )}
          {lessonsOpen && <LessonMenu done={lessonsDone} onStart={startLesson} onClose={() => setLessonsOpen(false)} />}
          {labOpen && <LabMenu onRun={runScenario} onClose={() => setLabOpen(false)} />}
        </div>

        <div className="controls">
          <button type="button" className="btn" disabled={step === 0} onClick={() => go(step - 1)}>
            ← Back
          </button>
          {step < STEPS.length - 1 && (
            <button type="button" className="btn btn--primary" disabled={!nextOk} onClick={() => go(step + 1)}>
              {step === 4 ? "Ask a question →" : "Next →"}
            </button>
          )}
          <label className="auto">
            <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Auto-play
          </label>
        </div>
      </section>
    </div>
  );
}

/* ------------------------------------------------------------------ actions -- */

function UploadAction(props: {
  doc?: SimDoc;
  samples: string[];
  config?: AppConfig;
  onFile: (f: File) => void;
  onSample: (name: string) => void;
  inputRef?: React.Ref<HTMLInputElement>;
}) {
  const { doc, samples, config, onFile, onSample, inputRef } = props;
  const [over, setOver] = useState(false);
  const [err, setErr] = useState<string>();
  const types = config?.supported_files ?? [".md", ".pdf", ".txt"];
  const maxMb = config?.max_upload_mb ?? 20;
  const busy = !!doc?.running;

  const pick = (f?: File) => {
    if (!f || busy) return;
    const ext = f.name.slice(f.name.lastIndexOf(".")).toLowerCase();
    if (!types.includes(ext)) return setErr(`Please use one of: ${types.join(", ")}`);
    if (f.size > maxMb * 1024 * 1024) return setErr(`Please use a file under ${maxMb} MB.`);
    setErr(undefined);
    onFile(f);
  };

  return (
    <div className="action">
      {samples.length > 0 && (
        <div className="chips">
          <span className="muted">Try a sample (one click):</span>
          {samples.map((n) => (
            <button key={n} type="button" className="chip" disabled={busy} onClick={() => onSample(n)}>
              {n}
            </button>
          ))}
        </div>
      )}
      <label
        className={`drop ${over ? "is-over" : ""} ${busy ? "is-busy" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          pick(e.dataTransfer.files[0]);
        }}
      >
        <input ref={inputRef} type="file" accept={types.join(",")} hidden disabled={busy} onChange={(e) => pick(e.target.files?.[0] ?? undefined)} />
        <b>Or drop your own {types.join(" / ")} file here</b>
        <span>or click to choose one (max {maxMb} MB)</span>
      </label>
      {(err || doc?.error) && <p className="err">{err ?? doc?.error}</p>}
    </div>
  );
}

function AskAction({ doc, current, onAsk, strategy, onStrategy }: { doc?: SimDoc; current?: string; onAsk: (q: string) => void; strategy: Strategy; onStrategy: (s: Strategy) => void }) {
  const [q, setQ] = useState(current ?? "");
  const chips = (doc && QUESTIONS[doc.name]) ?? GENERIC_QUESTIONS;
  return (
    <div className="action">
      <form
        className="ask"
        onSubmit={(e) => {
          e.preventDefault();
          onAsk(q);
        }}
      >
        <input autoFocus value={q} maxLength={500} onChange={(e) => setQ(e.target.value)} placeholder="Type a question about your document…" aria-label="Your question" />
        <button type="submit" className="btn btn--primary" disabled={!q.trim()}>
          Ask
        </button>
      </form>
      <div className="searchmode" role="group" aria-label="Search mode">
        <span className="searchmode__label">Search</span>
        {(["hybrid", "vector"] as const).map((m) => (
          <button key={m} type="button" aria-pressed={strategy === m} className={`searchmode__btn${strategy === m ? " is-on" : ""}`} onClick={() => onStrategy(m)}>
            {m === "hybrid" ? "Hybrid" : "Vector"}
          </button>
        ))}
        <span className="searchmode__hint">
          {strategy === "hybrid" ? "Meaning + exact words (best for codes and names)" : "Meaning only (embeddings)"}
        </span>
      </div>
      <div className="chips">
        {chips.map((c) => (
          <button key={c} type="button" className="chip" onClick={() => onAsk(c)}>
            {c}
          </button>
        ))}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- inspector -- */

function Inspector({ step, doc, answer }: { step: number; doc?: SimDoc; answer?: SimAnswer }) {
  if (step === 0) {
    if (!doc) return <p className="muted">No document yet.</p>;
    const done = (k: keyof SimDoc["ms"]) => (doc.ms[k] != null ? `✓ ${doc.ms[k]} ms` : doc.running ? "…" : "–");
    return (
      <Kv
        rows={[
          ["File", doc.name],
          ["Characters", doc.chars != null ? fmt(doc.chars) : "…"],
          ["Parse", done("parse")],
          ["Chunk", doc.chunks.length ? `✓ ${doc.chunks.length} chunk${doc.chunks.length === 1 ? "" : "s"} · ${doc.ms.chunk} ms` : done("chunk")],
          ["Embed", doc.embed ? `✓ ${doc.ms.embed} ms` : doc.chunks.length ? `${doc.embedDone} / ${doc.chunks.length} chunks` : "–"],
          ["Store", doc.documentId != null ? `✓ document #${doc.documentId}` : done("store")],
          ["Status", doc.error ? <span className="bad">failed</span> : doc.running ? <span className="muted">working…</span> : <span className="good">ready, press Next</span>],
        ]}
      />
    );
  }
  if (!doc) return null;

  if (step === 1) {
    const text = doc.text ?? "";
    return (
      <>
        <Kv rows={[["Characters", fmt(doc.chars ?? text.length)], ["Words", fmt((text.match(/\S+/g) ?? []).length)], ["About", `~${fmt(tokensOf(text.length))} tokens`], ["Parse time", `${doc.ms.parse} ms`]]} />
        <pre className="raw raw--typing">
          {text
            .slice(0, 1400)
            .split("\n")
            .map((line, i) => (
              <span key={i} className="ln" style={{ ["--i" as string]: i }}>
                {line || " "}
                {"\n"}
              </span>
            ))}
          {text.length > 1400 ? "…" : ""}
        </pre>
      </>
    );
  }

  if (step === 2) {
    return (
      <>
        <p className="muted">
          {doc.chunks.length} chunks · up to {doc.chunkSize} characters · {doc.overlap} characters of overlap
          {doc.chunks.length > MAX_TILES ? ` · first ${MAX_TILES} shown as cards in 3D` : ""}
        </p>
        {doc.chunks.map((c) => (
          <div key={c.index} className="row" style={{ ["--i" as string]: c.index }}>
            <span className="id">#{c.index}</span>
            <span>{c.text.slice(0, 180)}{c.text.length > 180 ? "…" : ""}</span>
            <span className="muted">{c.chars}ch</span>
          </div>
        ))}
      </>
    );
  }

  if (step === 3) {
    const e = doc.embed;
    if (!e) return <Waiting what="Embedding…" />;
    return (
      <>
        <Kv rows={[["Model", e.model], ["Numbers per chunk", fmt(e.dims)], ["Chunks embedded", fmt(doc.chunks.length)], ["Time", `${doc.ms.embed} ms`]]} />
        <div className="gap" />
        {e.samples.slice(0, 5).map((v, i) => (
          <Vec key={i} id={`#${i}`} nums={v} dims={e.dims} />
        ))}
      </>
    );
  }

  if (step === 4) {
    const mine = doc.points.filter((p) => p.document_id === doc.documentId).length;
    const others = new Set(doc.points.filter((p) => p.document_id !== doc.documentId).map((p) => p.document));
    return (
      <Kv
        rows={[
          ["Vectors stored", fmt(mine)],
          ["Numbers per vector", fmt(doc.embed?.dims ?? 0)],
          ["Original text kept", "yes, for the answer"],
          ["Other documents", others.size ? [...others].join(", ") : "none"],
          ["Total in database", `${fmt(doc.points.length)} chunks`],
          ["Status", <span className="good">✓ ready for questions</span>],
        ]}
      />
    );
  }

  if (step === 5) return answer ? <Kv rows={[["Question", answer.question]]} /> : <p className="muted">Waiting for a question…</p>;
  if (!answer) return null;
  if (answer.error && step >= 6) return <p className="err">{answer.error}</p>;

  if (step === 6) {
    const e = answer.embed;
    if (!e) return <Waiting what="Embedding the question…" />;
    return (
      <>
        <Kv rows={[["Text embedded", <code>{e.text}</code>], ["Model", e.model], ["Time", `${answer.ms.embed} ms`]]} />
        <div className="gap" />
        <Vec id="Q" nums={e.sample} dims={e.dims} />
      </>
    );
  }

  if (step === 7) {
    const hits = answer.hits;
    if (!hits) return <Waiting what="Searching…" />;
    const kept = hits.filter((h) => h.kept).length;
    return (
      <>
        <p className="muted">
          Top {answer.topK} by {answer.strategy ?? "vector"} search in {answer.ms.retrieve} ms. {kept} of {hits.length} scored at least {answer.minScore} and go to the prompt.
        </p>
        {hits.map((h, i) => (
          <div key={h.id} className={`row ${h.kept ? "is-hit" : "is-dropped"}`} style={{ ["--i" as string]: i }}>
            <span className="id">#{h.chunk_index}</span>
            <span>
              <span className="muted">{h.document}</span>
              <br />
              {h.content.slice(0, 140)}…
            </span>
            <span className="score">
              <span className="sbar">
                <i style={{ width: `${Math.max(0, h.score) * 100}%` }} />
              </span>
              {h.score.toFixed(2)}
            </span>
          </div>
        ))}
      </>
    );
  }

  if (step === 8) {
    if (!answer.messages) return <Waiting what="Building the prompt…" />;
    return (
      <>
        {answer.messages.map((m, i) => (
          <div key={i}>
            <div className="role">{m.role}</div>
            <pre className="raw">{m.content}</pre>
          </div>
        ))}
        <p className="muted">
          {fmt(answer.promptChars ?? 0)} characters · ~{fmt(tokensOf(answer.promptChars ?? 0))} tokens
        </p>
      </>
    );
  }

  if (step === 9) {
    const st = answer.stats;
    return (
      <>
        {answer.tokens ? (
          <div className={`answer ${answer.running ? "caret" : ""}`}>{answer.tokens}</div>
        ) : (
          <Waiting what="The model is reading the prompt…" />
        )}
        {st && (
          <Kv
            rows={[
              ["Model", st.model],
              ["Prompt tokens", fmt(st.prompt_tokens)],
              ["Answer tokens", fmt(st.output_tokens)],
              ["Speed", st.tokens_per_sec ? `${st.tokens_per_sec} tokens/s` : "–"],
              ["Time", `${fmt(Math.round(answer.ms.generate ?? 0))} ms`],
            ]}
          />
        )}
      </>
    );
  }

  // step 10: the answer
  const text = answer.answer ?? answer.tokens;
  if (!text) return <Waiting what="Waiting for the answer…" />;
  const kept = (answer.hits ?? []).filter((h) => h.kept);
  const cited = new Set([...text.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1])));
  return (
    <>
      <div className={`answer ${answer.running ? "caret" : ""}`}>
        <Cited text={text} hits={kept} />
      </div>
      {isIdk(text) ? (
        <div className="pill warn">
          {kept.length
            ? "The retrieved chunks don't contain the answer, so the model says it doesn't know instead of guessing."
            : `No chunk scored ${answer?.minScore ?? MIN_SCORE} or more, so the model got no context and says it doesn't know instead of guessing.`}
        </div>
      ) : cited.size ? (
        <div className="pill good">✓ Answer cites {cited.size} source{cited.size > 1 ? "s" : ""} from your documents</div>
      ) : (
        <div className="pill warn">The model gave no citations: check the answer against the chunks below.</div>
      )}
      {kept.map((h, i) =>
        cited.has(i + 1) || !cited.size ? (
          <div key={h.id} className="row" style={{ ["--i" as string]: i + 2 }}>
            <span className="id">[{i + 1}]</span>
            <span>
              <span className="muted">
                {h.document} · chunk {h.chunk_index}
              </span>
              <br />
              {h.content.slice(0, 260)}…
            </span>
            <span className="muted">{h.score.toFixed(2)}</span>
          </div>
        ) : null,
      )}
      {answer.ms.total != null && <p className="muted">Whole question took {fmt(Math.round(answer.ms.total))} ms.</p>}
    </>
  );
}

function Chat({ step, answer }: { step: number; answer?: SimAnswer }) {
  if (!answer || step < 5) return <div className="bubble bubble--sys">Ask me anything about your document.</div>;
  const text = answer.answer ?? answer.tokens;
  const kept = (answer.hits ?? []).filter((h) => h.kept);
  return (
    <>
      <div className="bubble bubble--user">{answer.question}</div>
      {step === 9 && text ? (
        <Streaming key={answer.question} text={text} />
      ) : step < 10 || !text ? (
        <div className="bubble bubble--bot bubble--wait">
          <i />
          <i />
          <i />
        </div>
      ) : (
        <div className={`bubble bubble--bot bubble--in ${isIdk(text) ? "bubble--idk" : ""}`}>
          <Cited text={text} hits={kept} />
        </div>
      )}
    </>
  );
}

/**
 * Generate step, on the phone: the reply grows by one word each time a token chip from the
 * model reaches the screen (same timing as the 3D stream), with a caret while it is writing.
 */
function Streaming({ text }: { text: string }) {
  const words = useMemo(() => answerWords(text), [text]);
  const [t0] = useState(() => performance.now());
  const reduced = typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const [n, setN] = useState(reduced ? words.length : 0);
  useEffect(() => {
    if (reduced) return;
    const id = setInterval(() => {
      const k = wordsArrived((performance.now() - t0) / 1000, Math.min(words.length, 48));
      // past the last chip shown in 3D, finish the rest at once
      setN(k >= Math.min(words.length, 48) ? words.length : k);
    }, 50);
    return () => clearInterval(id);
  }, [t0, words.length, reduced]);
  if (n === 0)
    return (
      <div className="bubble bubble--bot bubble--wait">
        <i />
        <i />
        <i />
      </div>
    );
  return (
    <div className="bubble bubble--bot">
      {words.slice(0, n).join(" ")}
      {n < words.length && <span className="typecaret" aria-hidden="true" />}
    </div>
  );
}

/* ------------------------------------------------------------------- reader -- */

/**
 * The document, full size. The sheet flies up from the desk and unfolds (CSS keyframes);
 * closing plays the same motion backwards before it unmounts.
 */
function Reader({ doc, onClosed }: { doc: SimDoc; onClosed: () => void }) {
  const [closing, setClosing] = useState(false);
  // with reduced motion there is no closing animation to wait for
  const close = useCallback(
    () => (window.matchMedia("(prefers-reduced-motion: reduce)").matches ? onClosed() : setClosing(true)),
    [onClosed],
  );
  const closeBtn = useRef<HTMLButtonElement>(null);
  const text = doc.text ?? "";

  // unmount once the fold-away animation (0.4 s in sim.css) has played
  useEffect(() => {
    if (!closing) return;
    const t = setTimeout(onClosed, 400);
    return () => clearTimeout(t);
  }, [closing, onClosed]);

  useEffect(() => {
    closeBtn.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [close]);

  const words = (text.match(/\S+/g) ?? []).length;
  return (
    <div
      className={`reader ${closing ? "is-closing" : ""}`}
      onClick={(e) => e.target === e.currentTarget && close()}
      role="dialog"
      aria-modal="true"
      aria-label={`Contents of ${doc.name}`}
    >
      <article className="reader__sheet">
        <header className="reader__head">
          <div>
            <div className="reader__name">{doc.name}</div>
            <div className="muted">
              {fmt(text.length)} characters · {fmt(words)} words · {doc.chunks.length} chunks · exactly the text the parser extracted
            </div>
          </div>
          <button ref={closeBtn} type="button" className="reader__close" onClick={close} aria-label="Close document">
            ×
          </button>
        </header>
        <div className="reader__body">
          {text.split("\n").map((line, i) => {
            const h = line.match(/^(#{1,6})\s+(.*)$/);
            if (h) return <div key={i} className={`reader__h reader__h${Math.min(h[1].length, 3)}`}>{h[2]}</div>;
            return line.trim() ? <p key={i}>{line}</p> : <div key={i} className="reader__gap" />;
          })}
        </div>
      </article>
    </div>
  );
}

/* ------------------------------------------------------------------ chunk viewer -- */

/** One chunk up close: its text, its real vector numbers, where it sits in the database, and its search score. */
function ChunkViewer(props: { doc: SimDoc; answer?: SimAnswer; index: number; onGo: (i: number) => void; onClose: () => void }) {
  const { doc, answer, index, onGo, onClose } = props;
  const n = Math.min(doc.chunks.length, MAX_TILES);
  const c = doc.chunks[index];
  const vec = doc.embed?.samples?.[index];
  const pt = doc.points.find((p) => p.document_id === doc.documentId && p.chunk_index === c.index);
  const hit = answer?.hits?.find((h) => h.id === pt?.id);
  const rank = hit ? (answer?.hits ?? []).indexOf(hit) + 1 : undefined;

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight" && index < n - 1) onGo(index + 1);
      if (e.key === "ArrowLeft" && index > 0) onGo(index - 1);
    };
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  }, [index, n, onGo, onClose]);

  return (
    <div className="codex" role="dialog" aria-modal="true" aria-label={`Chunk ${c.index}`} onClick={onClose}>
      <div className="codex__book chunkview" onClick={(e) => e.stopPropagation()}>
        <div className="codex__head">
          <h2>Chunk #{c.index}</h2>
          <span>
            {index + 1} of {n} · {fmt(c.chars)} characters · characters {fmt(c.start)}–{fmt(c.end)} of {doc.name}
          </span>
          <button type="button" className="codex__close" aria-label="Close chunk" onClick={onClose}>×</button>
        </div>
        <div key={index} className="chunkview__body enter">
          <section>
            <h3>The text</h3>
            <p className="chunkview__text">{c.text}</p>
          </section>
          <section>
            <h3>Its vector (meaning fingerprint)</h3>
            {vec ? (
              <>
                <div className="chunkview__bars" aria-hidden="true">
                  {vec.map((v, j) => (
                    <i key={j} className={v < 0 ? "is-neg" : ""} style={{ height: `${Math.min(100, Math.abs(v) * 400) + 4}%`, ["--j" as string]: j }} />
                  ))}
                </div>
                <code className="chunkview__nums">[{vec.map((v) => v.toFixed(3)).join(", ")}, … {fmt((doc.embed?.dims ?? 768) - vec.length)} more]</code>
                <p className="muted">
                  The first {vec.length} of {doc.embed?.dims ?? 768} numbers from {doc.embed?.model}. Chunks about similar things have numbers that point the same way.
                </p>
              </>
            ) : (
              <p className="muted">Not embedded yet. It gets its numbers at step 4.</p>
            )}
            {pt && (
              <p>
                <b>In the 3D cube</b> at x {pt.x.toFixed(2)}, y {pt.y.toFixed(2)}, z {(pt.z ?? 0).toFixed(2)} (768 dimensions squeezed into 3 with PCA).
              </p>
            )}
            {hit ? (
              <p className={hit.kept ? "pill good" : "pill warn"}>
                Search rank {rank} for "{answer?.question}": similarity {hit.score.toFixed(2)} · {hit.kept ? "sent to the model" : `below ${answer?.minScore ?? MIN_SCORE}, dropped`}
              </p>
            ) : answer?.hits ? (
              <p className="muted">Not among the {answer.topK} closest chunks for "{answer.question}".</p>
            ) : null}
          </section>
        </div>
        <div className="controls">
          <button type="button" className="btn" disabled={index === 0} onClick={() => onGo(index - 1)}>← Previous chunk</button>
          <button type="button" className="btn btn--primary" disabled={index >= n - 1} onClick={() => onGo(index + 1)}>Next chunk →</button>
        </div>
      </div>
    </div>
  );
}
