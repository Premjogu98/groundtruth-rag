/** Every knob of the pipeline the Simulation exposes in Advanced mode, remembered in localStorage. */
import { useCallback, useState } from "react";
import type { Strategy } from "../lib/api";
import { MIN_SCORE } from "../lib/defaults";

export type ChunkMode = "smart" | "fixed" | "sentence";
export type QueryMode = "none" | "rewrite" | "hyde";

export interface SimSettings {
  // indexing
  chunkSize: number;
  overlap: number;
  chunkMode: ChunkMode;
  // retrieval
  strategy: Strategy;
  topK: number;
  minScore: number;
  rerank: boolean;
  dims: number;
  queryMode: QueryMode;
  mmr: boolean;
  mmrLambda: number;
  docFilter: string[]; // empty = search every document
  useRag: boolean;
  // generation
  model: string | null; // null = the backend's default
  temperature: number;
  maxTokens: number | null; // null = no limit
  systemPrompt: string | null; // null = the backend's default RAG instructions
}

export const DEFAULTS: SimSettings = {
  chunkSize: 800,
  overlap: 150,
  chunkMode: "smart",
  strategy: "hybrid",
  topK: 4,
  minScore: MIN_SCORE,
  rerank: false,
  dims: 768,
  queryMode: "none",
  mmr: false,
  mmrLambda: 0.7,
  docFilter: [],
  useRag: true,
  model: null,
  temperature: 0.2,
  maxTokens: null,
  systemPrompt: null,
};

export const CHUNK_MODES: Record<ChunkMode, string> = {
  smart: "Window that ends on a paragraph, line, sentence or word boundary",
  fixed: "Cut every N characters exactly, even mid-word",
  sentence: "Pack whole sentences up to N characters",
};

export const DIMS = [768, 512, 256, 128, 64];

const KEY = "groundtruth-rag:sim-settings";

function load(): SimSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    const legacy = localStorage.getItem("groundtruth-rag:sim-strategy"); // from the earlier Vector / Hybrid switch
    return { ...DEFAULTS, ...(legacy === "vector" || legacy === "hybrid" ? { strategy: legacy } : {}), ...saved };
  } catch {
    return DEFAULTS;
  }
}

export function useSimSettings() {
  const [s, setS] = useState<SimSettings>(load);
  const update = useCallback((patch: Partial<SimSettings>) => {
    setS((cur) => {
      const next = { ...cur, ...patch };
      if (next.overlap >= next.chunkSize) next.overlap = Math.max(0, next.chunkSize - 10);
      localStorage.setItem(KEY, JSON.stringify(next));
      return next;
    });
  }, []);
  const reset = useCallback(() => {
    localStorage.setItem(KEY, JSON.stringify(DEFAULTS));
    setS(DEFAULTS);
  }, []);
  return [s, update, reset] as const;
}

/** What the backend should be sent: Beginner mode always uses the defaults (plus the search switch). */
export function effective(s: SimSettings, advanced: boolean): SimSettings {
  return advanced ? s : { ...DEFAULTS, strategy: s.strategy };
}

/** The exact /api/ask request body for these settings. */
export function askBody(question: string, s: SimSettings) {
  return {
    question,
    top_k: s.topK,
    threshold: s.minScore,
    use_rag: s.useRag,
    strategy: s.strategy,
    rerank: s.rerank,
    dims: s.dims,
    temperature: s.temperature,
    ...(s.model ? { model: s.model } : {}),
    ...(s.maxTokens ? { max_tokens: s.maxTokens } : {}),
    ...(s.systemPrompt?.trim() ? { system_prompt: s.systemPrompt } : {}),
    ...(s.queryMode !== "none" ? { query_mode: s.queryMode } : {}),
    ...(s.mmr ? { mmr: true, mmr_lambda: s.mmrLambda } : {}),
    ...(s.docFilter.length ? { doc_filter: s.docFilter } : {}),
    check_grounding: true,
  };
}

export const chunkBody = (s: SimSettings) => ({ chunk_size: s.chunkSize, overlap: s.overlap, mode: s.chunkMode });
