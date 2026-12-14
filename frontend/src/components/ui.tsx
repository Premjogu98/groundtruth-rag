import { useMemo, useState, type ReactNode } from "react";
import type { StepStatus } from "../hooks/useAsk";
import type { StepEvent } from "../lib/api";
import { chunkColor, fmtMs } from "../lib/format";

/* Each pipeline stage keeps one colour everywhere in the UI. */
export type Tone = "violet" | "amber" | "sky" | "emerald" | "slate" | "pink" | "teal";
export const TONE: Record<Tone, { solid: string; soft: string; text: string; ring: string; line: string }> = {
  violet: { solid: "bg-violet-500", soft: "bg-violet-50", text: "text-violet-700", ring: "ring-violet-200", line: "bg-violet-300" },
  amber: { solid: "bg-amber-500", soft: "bg-amber-50", text: "text-amber-700", ring: "ring-amber-200", line: "bg-amber-300" },
  sky: { solid: "bg-sky-500", soft: "bg-sky-50", text: "text-sky-700", ring: "ring-sky-200", line: "bg-sky-300" },
  emerald: { solid: "bg-emerald-500", soft: "bg-emerald-50", text: "text-emerald-700", ring: "ring-emerald-200", line: "bg-emerald-300" },
  slate: { solid: "bg-slate-500", soft: "bg-slate-50", text: "text-slate-700", ring: "ring-slate-200", line: "bg-slate-300" },
  pink: { solid: "bg-pink-500", soft: "bg-pink-50", text: "text-pink-700", ring: "ring-pink-200", line: "bg-pink-300" },
  teal: { solid: "bg-teal-500", soft: "bg-teal-50", text: "text-teal-700", ring: "ring-teal-200", line: "bg-teal-300" },
};

export function Spinner({ tone = "slate" }: { tone?: Tone }) {
  return <span className={`inline-block size-3 animate-spin rounded-full border-2 border-current border-t-transparent ${TONE[tone].text}`} />;
}

function StatusDot({ n, tone, status }: { n: number; tone: Tone; status: StepStatus }) {
  const base = "grid size-7 shrink-0 place-items-center rounded-full text-xs font-semibold";
  if (status === "done") return <span className={`${base} ${TONE[tone].solid} text-white`}>✓</span>;
  if (status === "error") return <span className={`${base} bg-rose-500 text-white`}>!</span>;
  if (status === "active")
    return <span className={`${base} ${TONE[tone].soft} ${TONE[tone].text} animate-pulse ring-4 ${TONE[tone].ring}`}>{n}</span>;
  return <span className={`${base} bg-slate-100 text-slate-400`}>{n}</span>;
}

export interface StepperItem {
  key: string;
  label: string;
  tone: Tone;
  status: StepStatus;
  ms?: number;
}

/** Horizontal progress bar of pipeline steps. */
export function Stepper({ steps, compact = false }: { steps: StepperItem[]; compact?: boolean }) {
  return (
    <ol className="flex items-center gap-2">
      {steps.map((s, i) => (
        <li key={s.key} className={`flex items-center gap-2 ${i < steps.length - 1 ? "flex-1" : ""}`}>
          <div className="flex min-w-0 items-center gap-2">
            <StatusDot n={i + 1} tone={s.tone} status={s.status} />
            <div className="min-w-0 leading-tight">
              <div
                className={`whitespace-nowrap font-medium ${compact ? "text-xs" : "text-sm"} ${
                  s.status === "pending" || s.status === "skipped" ? "text-slate-400" : "text-slate-800"
                } ${s.status === "skipped" ? "line-through" : ""}`}
              >
                {s.label}
              </div>
              <div className="h-4 font-mono text-[11px] text-slate-400">
                {s.status === "active" ? "running…" : s.status === "skipped" ? "skipped" : fmtMs(s.ms)}
              </div>
            </div>
          </div>
          {i < steps.length - 1 && (
            <div className={`h-0.5 min-w-4 flex-1 rounded ${s.status === "done" ? TONE[s.tone].line : "bg-slate-200"}`} />
          )}
        </li>
      ))}
    </ol>
  );
}

/** One card per pipeline step; appears when its SSE event arrives. */
export function StepCard(props: {
  n: number | string;
  title: string;
  tone: Tone;
  status: StepStatus;
  ms?: number;
  explain?: ReactNode;
  right?: ReactNode;
  children?: ReactNode;
}) {
  const { n, title, tone, status, ms, explain, right, children } = props;
  return (
    <section
      className={`enter rounded-xl border bg-white shadow-sm ${status === "error" ? "border-rose-300" : "border-slate-200"} ${
        status === "active" ? `ring-2 ${TONE[tone].ring}` : ""
      }`}
    >
      <header className="flex items-center gap-3 border-b border-slate-100 px-4 py-2.5">
        <span className={`grid size-6 place-items-center rounded-full text-xs font-semibold text-white ${TONE[tone].solid}`}>{n}</span>
        <h3 className="font-semibold text-slate-800">{title}</h3>
        {status === "active" && <Spinner tone={tone} />}
        <div className="ml-auto flex items-center gap-3 text-xs text-slate-500">
          {right}
          {ms !== undefined && <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono">{fmtMs(ms)}</span>}
        </div>
      </header>
      {explain && <p className="px-4 pt-3 text-[13px] leading-relaxed text-slate-500">{explain}</p>}
      <div className="p-4">{children}</div>
    </section>
  );
}

/** First few numbers of an embedding as a tiny bar chart: up = positive, down = negative. */
export function VectorBars({ sample, dims }: { sample: number[]; dims: number }) {
  const max = Math.max(...sample.map(Math.abs), 1e-6);
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
      <div className="flex h-14 items-stretch gap-1" aria-label="embedding preview">
        {sample.map((v, i) => (
          <div key={i} className="flex w-4 flex-col" title={v.toFixed(4)}>
            <div className="flex flex-1 items-end border-b border-slate-300">
              {v > 0 && <div className="w-full rounded-t-sm bg-violet-500" style={{ height: `${(v / max) * 100}%` }} />}
            </div>
            <div className="flex flex-1 items-start">
              {v < 0 && <div className="w-full rounded-b-sm bg-violet-300" style={{ height: `${(-v / max) * 100}%` }} />}
            </div>
          </div>
        ))}
        <div className="self-center pl-1 text-slate-400">…</div>
      </div>
      <code className="text-xs text-slate-600">
        [{sample.map((v) => (v >= 0 ? "+" : "") + v.toFixed(3)).join(", ")}, …]
        <span className="ml-2 text-slate-400">{dims} numbers in total</span>
      </code>
    </div>
  );
}

/** Where each chunk sits in the document; alternating rows make overlaps visible. */
export function ChunkMap(props: {
  chunks: { index: number; start: number; end: number }[];
  total: number;
  selected?: number;
  onSelect?: (index: number) => void;
}) {
  const { chunks, total, selected, onSelect } = props;
  if (!total) return null;
  return (
    <div className="relative h-8 w-full rounded-md bg-slate-100">
      {chunks.map((c) => (
        <button
          key={c.index}
          type="button"
          title={`chunk ${c.index} · chars ${c.start}–${c.end}`}
          onClick={() => onSelect?.(c.index)}
          className={`absolute h-3.5 rounded-sm border border-black/10 transition hover:brightness-95 ${
            selected === c.index ? "z-10 ring-2 ring-slate-700" : ""
          }`}
          style={{
            left: `${(c.start / total) * 100}%`,
            width: `${((c.end - c.start) / total) * 100}%`,
            top: c.index % 2 ? 16 : 2,
            background: chunkColor(c.index),
          }}
        />
      ))}
    </div>
  );
}

/** Text clamped to two lines; click to expand. */
export function Expandable({ text, className = "" }: { text: string; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <button
      type="button"
      onClick={() => setOpen(!open)}
      className={`w-full text-left text-[13px] whitespace-pre-wrap text-slate-600 ${open ? "block" : "line-clamp-2"} ${className}`}
      title={open ? "click to collapse" : "click to expand"}
    >
      {text}
    </button>
  );
}

interface LogRow {
  step: string;
  ms?: number;
  body: string;
}

function compress(events: StepEvent[]): LogRow[] {
  const rows: LogRow[] = [];
  let tokens: string[] = [];
  const flush = () => {
    if (tokens.length) rows.push({ step: `token ×${tokens.length}`, body: JSON.stringify(tokens.join("")) });
    tokens = [];
  };
  for (const ev of events) {
    if (ev.step === "token") {
      tokens.push(String(ev.data.text ?? ""));
      continue;
    }
    flush();
    rows.push({ step: ev.step, ms: ev.ms, body: JSON.stringify(ev.data) });
  }
  flush();
  return rows;
}

/** The raw SSE events as they arrived: exactly what the backend sent. */
export function EventLog({ events }: { events: StepEvent[] }) {
  const rows = useMemo(() => compress(events), [events]);
  if (!events.length) return null;
  return (
    <details className="rounded-xl border border-slate-200 bg-white text-sm">
      <summary className="cursor-pointer px-4 py-2.5 font-medium text-slate-600 select-none">
        Raw SSE events <span className="font-normal text-slate-400">· {events.length} received from the backend</span>
      </summary>
      <ol className="max-h-80 overflow-auto border-t border-slate-100 px-4 py-2 font-mono text-xs">
        {rows.map((r, i) => (
          <li key={i} className="flex gap-3 py-0.5">
            <span className="w-28 shrink-0 font-semibold text-indigo-600">{r.step}</span>
            <span className="w-14 shrink-0 text-right text-slate-400">{fmtMs(r.ms)}</span>
            <span className="truncate text-slate-600" title={r.body.slice(0, 2000)}>
              {r.body.slice(0, 400)}
            </span>
          </li>
        ))}
      </ol>
    </details>
  );
}
