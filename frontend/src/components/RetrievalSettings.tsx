import type { ReactNode } from "react";
import type { Strategy } from "../lib/api";

export const STRATEGY_INFO: Record<Strategy, { label: string; tip: string }> = {
  vector: { label: "Vector", tip: "Compare embeddings (meaning). Finds paraphrases; can miss exact codes and names." },
  keyword: { label: "Keyword", tip: "BM25 word matching. Finds exact tokens like “E-17”; blind to synonyms." },
  hybrid: { label: "Hybrid", tip: "Run both searches and merge the two rankings (Reciprocal Rank Fusion)." },
};

export const describeStrategy = (strategy: Strategy, rerank: boolean) => STRATEGY_INFO[strategy].label + (rerank ? " + rerank" : "");

/** Strategy picker + rerank switch, shared by Ask, Compare and Playground. */
export function RetrievalSettings(props: {
  strategy: Strategy;
  rerank: boolean;
  onChange: (s: { strategy: Strategy; rerank: boolean }) => void;
  disabled?: boolean;
}) {
  const { strategy, rerank, onChange, disabled } = props;
  return (
    <div className={`flex flex-wrap items-center gap-x-4 gap-y-2 ${disabled ? "opacity-40" : ""}`}>
      <div className="inline-flex overflow-hidden rounded-lg border border-slate-300 text-sm" role="group" aria-label="search strategy">
        {(Object.keys(STRATEGY_INFO) as Strategy[]).map((s) => (
          <button
            key={s}
            type="button"
            disabled={disabled}
            title={STRATEGY_INFO[s].tip}
            aria-pressed={strategy === s}
            onClick={() => onChange({ strategy: s, rerank })}
            className={`px-3 py-1 ${strategy === s ? "bg-amber-500 font-medium text-white" : "bg-white text-slate-600 hover:bg-slate-50"}`}
          >
            {STRATEGY_INFO[s].label}
          </button>
        ))}
      </div>
      <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-600" title="A cross-encoder reads the question and each candidate chunk together and re-orders the best 20. Slower, usually more accurate.">
        <span
          role="switch"
          aria-checked={rerank}
          aria-label="rerank"
          onClick={() => !disabled && onChange({ strategy, rerank: !rerank })}
          className={`relative h-5 w-9 rounded-full transition ${rerank ? "bg-violet-600" : "bg-slate-300"}`}
        >
          <span className={`absolute top-0.5 size-4 rounded-full bg-white shadow transition-all ${rerank ? "left-4.5" : "left-0.5"}`} />
        </span>
        <span className="font-medium">rerank</span>
      </label>
    </div>
  );
}

/** Plain-language explanation of what the chosen retrieval does. */
export function RetrieveExplain({ strategy, rerank }: { strategy: Strategy; rerank: boolean }): ReactNode {
  return (
    <>
      {strategy === "vector" && (
        <>
          PostgreSQL compares the question vector with every chunk vector and returns the closest ones. The score is the cosine similarity: 1.0 = same direction
          (same meaning), 0 = unrelated.
        </>
      )}
      {strategy === "keyword" && (
        <>
          <b>Keyword search (BM25)</b>: chunks are ranked by the words they share with the question, counting rare words (like “E-17”) for more than common ones.
          It finds exact codes and names that embeddings blur, but doesn't understand synonyms. The bar still shows the cosine similarity.
        </>
      )}
      {strategy === "hybrid" && (
        <>
          <b>Hybrid</b>: vector search and keyword search each produce a ranking, and Reciprocal Rank Fusion merges them: a chunk earns 1/(60+rank) from each list.
          Chunks that both searches like rise to the top. The chips show each search's rank.
        </>
      )}
      {rerank && (
        <>
          {" "}
          <b>Rerank</b>: the best 20 candidates were then re-scored by a cross-encoder that reads the question and the chunk together, and the list was re-ordered by that
          score (chips show where each chunk was before).
        </>
      )}{" "}
      Click a document name to see the chunk in its source.
    </>
  );
}

/** Small chips under a hit explaining its position. Only shown when more than plain vector search was used. */
export function RankChips({ hit, show }: { hit: import("../lib/api").Hit; show: boolean }) {
  if (!show) return null;
  const chip = "rounded px-1.5 py-0.5 font-mono text-[11px]";
  return (
    <span className="flex flex-wrap items-center gap-1">
      {hit.vector_rank != null && <span className={`${chip} bg-violet-50 text-violet-700`} title="position in the vector (meaning) ranking">vec #{hit.vector_rank}</span>}
      {hit.keyword_rank != null && (
        <span className={`${chip} bg-sky-50 text-sky-700`} title={`position in the keyword ranking · BM25 score ${hit.keyword_score}`}>
          kw #{hit.keyword_rank}
        </span>
      )}
      {hit.fused_score != null && <span className={`${chip} bg-amber-50 text-amber-700`} title="Reciprocal Rank Fusion score: sum of 1/(60+rank) over both rankings">rrf {hit.fused_score.toFixed(4)}</span>}
      {hit.rerank_score != null && (
        <span className={`${chip} bg-fuchsia-50 text-fuchsia-700`} title={`cross-encoder score ${hit.rerank_score} (higher = more relevant); before reranking this chunk was #${hit.pre_rank}`}>
          rerank {hit.rerank_score.toFixed(1)}
          {hit.pre_rank != null && hit.rank != null && hit.pre_rank !== hit.rank && (
            <b className={hit.pre_rank > hit.rank ? "text-emerald-600" : "text-rose-600"}> {hit.pre_rank > hit.rank ? "↑" : "↓"}#{hit.pre_rank}</b>
          )}
        </span>
      )}
    </span>
  );
}
