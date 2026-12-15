import type { AppConfig, Health } from "../lib/api";
import { setMode, useMode } from "../lib/mode";

export type Tab = "sim" | "ask" | "compare" | "playground" | "map" | "evaluate" | "ingest" | "doc";

function Pill({ ok, warm, label, title }: { ok: boolean; warm?: boolean; label: string; title: string }) {
  const color = !ok ? "bg-rose-500" : warm === false ? "bg-amber-400" : "bg-emerald-500";
  return (
    <span title={title} className="flex w-fit items-center gap-1.5 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-600">
      <span className={`size-2 rounded-full ${color}`} />
      {label}
    </span>
  );
}

/** One summary pill ("All services ready"); click it for each service's status. */
function StatusMenu({ health, healthError, config, loaded, modelOk }: {
  health?: Health; healthError?: string; config?: AppConfig; loaded: (m: string) => boolean | undefined; modelOk: (m: string) => boolean;
}) {
  const models = config ? [config.embed_model, config.llm_model] : [];
  const down = healthError ? 1 : health ? [health.database === "ok", health.ollama === "ok", ...models.map(modelOk)].filter((x) => !x).length : 0;
  const cold = health ? models.filter((m) => modelOk(m) && !loaded(m)).length : 0;
  const [dot, label] = healthError
    ? ["bg-rose-500", "API unreachable"]
    : !health
      ? ["bg-slate-300", "Checking services…"]
      : down
        ? ["bg-rose-500", `${down} service${down === 1 ? "" : "s"} down`]
        : cold
          ? ["bg-amber-400", "Ready · models warming up"]
          : ["bg-emerald-500", "All services ready"];
  return (
    <details className="relative ml-auto">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1 text-xs text-slate-600 hover:border-slate-300 [&::-webkit-details-marker]:hidden">
        <span className={`size-2 rounded-full ${dot}`} />
        {label}
        <span className="text-slate-400">▾</span>
      </summary>
      <div className="absolute right-0 top-full z-50 mt-2 flex w-64 flex-col gap-2 rounded-xl border border-slate-200 bg-white p-3 shadow-lg">
        {healthError ? (
          <Pill ok={false} label="API unreachable" title={healthError} />
        ) : health ? (
          <>
            <Pill ok={health.database === "ok"} label="PostgreSQL + pgvector" title={health.database} />
            <Pill ok={health.ollama === "ok"} label="Ollama" title={health.ollama} />
            {models.map((m) => (
              <Pill
                key={m}
                ok={modelOk(m)}
                warm={loaded(m)}
                label={m}
                title={!modelOk(m) ? health.models[m] ?? "missing" : loaded(m) ? "loaded in GPU memory (fast)" : "not loaded yet: the first request will be slower"}
              />
            ))}
            <p className="text-xs text-slate-500">Green: ready. Amber: installed but not loaded yet, so the first request is slower.</p>
          </>
        ) : (
          <span className="text-xs text-slate-400">checking services…</span>
        )}
      </div>
    </details>
  );
}

export function Header(props: { health?: Health; healthError?: string; config?: AppConfig; tab: Tab; docName?: string; onTab: (t: Tab) => void }) {
  const { health, tab, docName, onTab } = props;
  const loaded = (m: string) => health?.loaded.some((x) => x === m || x === `${m}:latest`);
  const modelOk = (m: string) => health?.models[m] === "ok";
  const mode = useMode();
  const adv = mode === "advanced";
  const tabs: { key: Tab; label: string; show: boolean }[] = [
    { key: "sim", label: "▶ Simulation", show: true },
    { key: "ask", label: "Ask", show: true },
    { key: "compare", label: "Compare", show: adv },
    { key: "playground", label: "Playground", show: adv },
    { key: "map", label: "Map", show: adv },
    { key: "evaluate", label: "Evaluate", show: adv },
    { key: "ingest", label: "Ingest", show: adv },
    { key: "doc", label: docName ?? "Document", show: !!docName },
  ];

  return (
    <header className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-slate-200 bg-white px-5 py-2.5">
      <div className="flex items-center gap-2.5">
        <span className="grid size-8 place-items-center rounded-lg bg-indigo-600 text-white">
          <span className="size-3 rounded-full bg-white" />
        </span>
        <div className="leading-tight">
          <div className="font-semibold text-slate-900">groundtruth-rag</div>
          <div className="text-xs text-slate-500">watch retrieval-augmented generation, step by step</div>
        </div>
      </div>

      <div className="flex items-center rounded-lg border border-slate-200 bg-slate-100 p-0.5 text-sm" role="group" aria-label="Learning mode">
        {(["beginner", "advanced"] as const).map((m) => (
          <button
            key={m}
            type="button"
            aria-pressed={mode === m}
            title={m === "beginner" ? "Guided: the simulation and Ask, with sensible defaults" : "Every tab, plus developer controls on each step"}
            onClick={() => setMode(m)}
            className={`rounded-md px-3 py-1 font-medium transition ${mode === m ? (m === "advanced" ? "bg-indigo-600 text-white shadow-sm" : "bg-white text-slate-900 shadow-sm") : "text-slate-500 hover:text-slate-800"}`}
          >
            {m === "beginner" ? "Beginner" : "Advanced"}
          </button>
        ))}
      </div>

      <nav className="flex min-w-0 max-w-full gap-1 overflow-x-auto">
        {tabs
          .filter((t) => t.show)
          .map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => onTab(t.key)}
              className={`max-w-56 shrink-0 truncate rounded-lg px-3 py-1.5 text-sm font-medium ${
                tab === t.key ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              {t.label}
            </button>
          ))}
      </nav>

      <StatusMenu {...props} loaded={loaded} modelOk={modelOk} />
    </header>
  );
}
