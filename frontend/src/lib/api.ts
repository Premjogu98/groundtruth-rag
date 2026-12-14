/** Types mirroring the FastAPI responses + small fetch helpers. */

export interface StepEvent<T = Record<string, unknown>> {
  step: string;
  ms: number;
  data: T;
}

export type Strategy = "vector" | "keyword" | "hybrid";

export interface Hit {
  id: number;
  document: string;
  chunk_index: number;
  content: string;
  start_char: number;
  end_char: number;
  score: number;
  /** false = scored below the similarity threshold, so it never reached the prompt */
  kept: boolean;
  /** final position, after fusion / reranking */
  rank?: number;
  vector_rank?: number | null;
  keyword_rank?: number | null;
  keyword_score?: number | null;
  /** hybrid only: Reciprocal Rank Fusion score */
  fused_score?: number | null;
  /** position before the reranker re-ordered the candidates */
  pre_rank?: number;
  rerank_score?: number | null;
}

export type Timings = Partial<Record<"vector_ms" | "keyword_ms" | "rerank_ms", number>>;

export interface Message {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface DocumentSummary {
  id: number;
  name: string;
  chars: number;
  chunks: number;
  created_at: string;
}

export interface ChunkRow {
  id: number;
  chunk_index: number;
  content: string;
  start_char: number;
  end_char: number;
}

export interface DocumentDetail {
  id: number;
  name: string;
  source_path: string;
  content: string;
  created_at: string;
  chunks: ChunkRow[];
}

export interface Health {
  ok: boolean;
  database: string;
  ollama: string;
  models: Record<string, string>;
  loaded: string[];
  reranker: { model: string; loaded: boolean };
}

export interface AppConfig {
  embed_model: string;
  embed_dim: number;
  llm_model: string;
  defaults: { chunk_size: number; overlap: number; top_k: number; temperature: number; threshold: number; system_prompt?: string };
  chunk_modes?: string[];
  dims_options?: number[];
  supported_files: string[];
  max_upload_mb: number;
  rerank_model: string;
  strategies: Strategy[];
}

export interface EvalQuestion {
  id: number;
  question: string;
  expected_doc: string;
  snippet: string;
  builtin: boolean;
}

export interface EvalRow {
  id: number;
  rank: number | null;
  ms: number;
  top: { document: string; chunk_index: number; preview: string } | null;
}

export interface EvalSummary {
  n: number;
  hit1: number;
  hit3: number;
  hit5: number;
  mrr: number;
  avg_ms: number;
}

export interface EvalConfig {
  id: string;
  strategy: Strategy;
  rerank: boolean;
  chunk_size: number | null;
  overlap: number | null;
}

export interface EvalConfigResult extends EvalConfig {
  chunks: number;
  summary: EvalSummary;
  rows: EvalRow[];
}

export interface MapPoint {
  id: number;
  document_id: number;
  document: string;
  chunk_index: number;
  x: number;
  y: number;
  /** only when the map was requested with dims: 3 */
  z?: number;
  preview: string;
}

export interface MapResponse {
  points: MapPoint[];
  query: { x: number; y: number; z?: number } | null;
  explained: number[];
}

export interface RetrieveResponse {
  hits: Hit[];
  top_k: number;
  threshold: number;
  strategy: Strategy;
  rerank: boolean;
  timings: Timings;
  ms: number;
}

export interface ChunkPreview {
  total: number;
  chunks: { index: number; start: number; end: number; chars: number }[];
}

/** FastAPI errors are {detail: string} or, for validation, {detail: [{msg}]} */
export async function errorMessage(res: Response): Promise<string> {
  try {
    const body = await res.json();
    if (typeof body.detail === "string") return body.detail;
    if (Array.isArray(body.detail)) return body.detail.map((d: { msg: string }) => d.msg).join("; ");
  } catch {
    /* not JSON */
  }
  return `${res.status} ${res.statusText}`;
}

async function getJSON<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(await errorMessage(res));
  return res.json() as Promise<T>;
}

export const api = {
  health: () => getJSON<Health>("/api/health"),
  config: () => getJSON<AppConfig>("/api/config"),
  documents: () => getJSON<DocumentSummary[]>("/api/documents"),
  document: (id: number) => getJSON<DocumentDetail>(`/api/documents/${id}`),
  deleteDocument: (id: number) => getJSON<{ deleted: number }>(`/api/documents/${id}`, { method: "DELETE" }),
  samples: () => getJSON<string[]>("/api/samples"),
  map: (question?: string, dims: 2 | 3 = 2) =>
    getJSON<MapResponse>("/api/map", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: question || null, dims }),
    }),
  retrieve: (question: string, top_k: number, threshold: number, strategy: Strategy, rerank: boolean, signal?: AbortSignal) =>
    getJSON<RetrieveResponse>("/api/retrieve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question, top_k, threshold, strategy, rerank }),
      signal,
    }),
  chunkPreview: (doc_id: number, chunk_size: number, overlap: number, signal?: AbortSignal) =>
    getJSON<ChunkPreview>("/api/chunk-preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ doc_id, chunk_size, overlap }),
      signal,
    }),
  evalQuestions: () => getJSON<EvalQuestion[]>("/api/eval/questions"),
  seedEval: () => getJSON<{ loaded: number; total: number }>("/api/eval/seed", { method: "POST" }),
  addEvalQuestion: (q: { question: string; expected_doc: string; snippet: string }) =>
    getJSON<EvalQuestion>("/api/eval/questions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(q) }),
  deleteEvalQuestion: (id: number) => getJSON<{ deleted: number }>(`/api/eval/questions/${id}`, { method: "DELETE" }),
  reset: () => getJSON<{ reset: boolean }>("/api/reset", { method: "POST" }),
};
