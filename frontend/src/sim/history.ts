/** The last runs of the Simulation, kept in localStorage so they survive a refresh. */
import type { SimSettings } from "./settings";
import type { SimAnswer } from "./useSimulation";

export interface SavedRun {
  id: number;
  at: string;
  question: string;
  settings: SimSettings;
  hits: { document: string; chunk_index: number; score: number; kept: boolean }[];
  answer: string;
  grounded?: { supported: number; total: number };
  totalMs?: number;
  promptTokens?: number;
}

const KEY = "groundtruth-rag:sim-history";
const MAX = 25;
const listeners = new Set<() => void>();

export function loadRuns(): SavedRun[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "[]");
  } catch {
    return [];
  }
}

export function saveRun(a: SimAnswer, settings: SimSettings) {
  const g = a.grounding?.filter((x) => x.verdict !== "abstained");
  const run: SavedRun = {
    id: Date.now(),
    at: new Date().toISOString(),
    question: a.question,
    settings,
    hits: (a.hits ?? []).map((h) => ({ document: h.document, chunk_index: h.chunk_index, score: h.score, kept: h.kept })),
    answer: a.answer ?? a.tokens,
    grounded: g?.length ? { supported: g.filter((x) => x.verdict === "supported").length, total: g.length } : undefined,
    totalMs: a.ms.total,
    promptTokens: a.stats?.prompt_tokens,
  };
  localStorage.setItem(KEY, JSON.stringify([run, ...loadRuns()].slice(0, MAX)));
  listeners.forEach((f) => f());
}

export function clearRuns() {
  localStorage.removeItem(KEY);
  listeners.forEach((f) => f());
}

export function onRunsChange(f: () => void) {
  listeners.add(f);
  return () => {
    listeners.delete(f);
  };
}
