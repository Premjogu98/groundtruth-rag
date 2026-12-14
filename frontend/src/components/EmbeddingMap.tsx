import { useEffect, useMemo, useState } from "react";
import { api, type Hit, type MapPoint, type MapResponse } from "../lib/api";
import { Spinner } from "./ui";

/** One colour per document (same palette order as the chunk highlights). */
export const DOC_COLORS = ["#6366f1", "#10b981", "#f59e0b", "#ec4899", "#0ea5e9", "#8b5cf6", "#ef4444"];
const docColor = (docId: number, order: number[]) => DOC_COLORS[order.indexOf(docId) % DOC_COLORS.length];

const W = 640;
const H = 380;
const PAD = 36;

function Star({ x, y, r }: { x: number; y: number; r: number }) {
  const pts = Array.from({ length: 10 }, (_, i) => {
    const a = (Math.PI / 5) * i - Math.PI / 2;
    const rad = i % 2 ? r * 0.45 : r;
    return `${x + rad * Math.cos(a)},${y + rad * Math.sin(a)}`;
  }).join(" ");
  return <polygon points={pts} fill="#f43f5e" stroke="white" strokeWidth={1.5} />;
}

/**
 * Every chunk as a dot in 2D (PCA of the 768-dim vectors). The question is a star in
 * the same space; lines connect it to the chunks that were retrieved.
 */
export function EmbeddingMap(props: {
  map: MapResponse;
  hits?: Hit[];
  onOpen?: (p: MapPoint) => void;
}) {
  const { map, hits = [], onOpen } = props;
  const [hover, setHover] = useState<MapPoint>();

  const docOrder = useMemo(() => [...new Set(map.points.map((p) => p.document_id))], [map.points]);
  const hitById = useMemo(() => new Map(hits.map((h, i) => [h.id, { hit: h, rank: i + 1 }])), [hits]);
  const keptRank = useMemo(() => {
    const ranks = new Map<number, number>();
    hits.filter((h) => h.kept).forEach((h, i) => ranks.set(h.id, i + 1));
    return ranks;
  }, [hits]);

  // scale so that all points (and the star) fit with a margin
  const { sx, sy } = useMemo(() => {
    const xs = [...map.points.map((p) => p.x), ...(map.query ? [map.query.x] : [])];
    const ys = [...map.points.map((p) => p.y), ...(map.query ? [map.query.y] : [])];
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const spanX = x1 - x0 || 1;
    const spanY = y1 - y0 || 1;
    return {
      sx: (x: number) => PAD + ((x - x0) / spanX) * (W - 2 * PAD),
      sy: (y: number) => H - PAD - ((y - y0) / spanY) * (H - 2 * PAD),
    };
  }, [map]);

  if (!map.points.length)
    return <p className="rounded-lg border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">No chunks to draw yet: ingest some documents.</p>;

  const docs = docOrder.map((id) => ({ id, name: map.points.find((p) => p.document_id === id)!.document }));
  const q = map.query;
  const shown = hover;

  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full rounded-lg border border-slate-200 bg-slate-50" role="img" aria-label="2D map of chunk embeddings">
        {/* faint grid so the space feels like a space */}
        {[0.25, 0.5, 0.75].map((f) => (
          <g key={f} stroke="#e2e8f0" strokeWidth={1}>
            <line x1={W * f} y1={0} x2={W * f} y2={H} />
            <line x1={0} y1={H * f} x2={W} y2={H * f} />
          </g>
        ))}

        {/* lines from the question to every retrieved chunk */}
        {q &&
          map.points
            .filter((p) => hitById.has(p.id))
            .map((p) => {
              const kept = hitById.get(p.id)!.hit.kept;
              return (
                <line
                  key={`l${p.id}`}
                  x1={sx(q.x)}
                  y1={sy(q.y)}
                  x2={sx(p.x)}
                  y2={sy(p.y)}
                  stroke={kept ? "#f59e0b" : "#94a3b8"}
                  strokeWidth={kept ? 2 : 1.5}
                  strokeDasharray={kept ? undefined : "4 4"}
                />
              );
            })}

        {map.points.map((p) => {
          const h = hitById.get(p.id);
          const rank = keptRank.get(p.id);
          const dim = hits.length > 0 && !h;
          return (
            <g
              key={p.id}
              onMouseEnter={() => setHover(p)}
              onMouseLeave={() => setHover(undefined)}
              onClick={() => onOpen?.(p)}
              className={onOpen ? "cursor-pointer" : ""}
              opacity={dim ? 0.35 : 1}
            >
              {h && <circle cx={sx(p.x)} cy={sy(p.y)} r={13} fill="none" stroke={h.hit.kept ? "#f59e0b" : "#94a3b8"} strokeWidth={2.5} strokeDasharray={h.hit.kept ? undefined : "3 3"} />}
              <circle cx={sx(p.x)} cy={sy(p.y)} r={shown?.id === p.id ? 9 : 7} fill={docColor(p.document_id, docOrder)} stroke="white" strokeWidth={1.5} />
              {rank && (
                <text x={sx(p.x)} y={sy(p.y) - 17} textAnchor="middle" fontSize={11} fontWeight={700} fill="#92400e">
                  [{rank}]
                </text>
              )}
            </g>
          );
        })}

        {q && (
          <g>
            <title>your question</title>
            <Star x={sx(q.x)} y={sy(q.y)} r={13} />
            <text x={sx(q.x)} y={sy(q.y) + 27} textAnchor="middle" fontSize={11} fontWeight={600} fill="#be123c">
              question
            </text>
          </g>
        )}
      </svg>

      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
        {docs.map((d) => (
          <span key={d.id} className="flex items-center gap-1.5">
            <span className="inline-block size-2.5 rounded-full" style={{ background: docColor(d.id, docOrder) }} />
            {d.name}
          </span>
        ))}
        {q && (
          <span className="flex items-center gap-1.5">
            <span className="text-rose-500">★</span> question
          </span>
        )}
        {hits.length > 0 && (
          <span>
            <span className="text-amber-500">━</span> kept · <span className="text-slate-400">╌</span> dropped
          </span>
        )}
        <span className="ml-auto" title="PCA: the two directions along which the 768-dim vectors vary the most">
          2D keeps {Math.round((map.explained[0] + map.explained[1]) * 100)}% of the variation
        </span>
      </div>

      <div className="mt-2 min-h-12 rounded-lg bg-slate-50 px-3 py-2 text-[13px] text-slate-600">
        {shown ? (
          <>
            <b className="text-slate-800">
              {shown.document} · chunk {shown.chunk_index}
            </b>
            {hitById.get(shown.id) && <span className="ml-2 font-mono text-amber-700">score {hitById.get(shown.id)!.hit.score.toFixed(3)}</span>}
            <div className="line-clamp-2 text-slate-500">{shown.preview}</div>
          </>
        ) : (
          <span className="text-slate-400">Hover a dot to read the chunk{onOpen ? ", click to open it in its document" : ""}.</span>
        )}
      </div>
    </div>
  );
}

/**
 * Fetches the map (and, if a question is given but no hits, runs retrieval itself) and draws it.
 * `refreshKey` changes when documents change, so the map redraws after ingesting.
 */
export function MapPanel(props: {
  question?: string;
  hits?: Hit[];
  topK?: number;
  threshold?: number;
  refreshKey: string;
  onOpen?: (p: MapPoint) => void;
}) {
  const { question, hits, topK = 4, threshold = 0, refreshKey, onOpen } = props;
  const [map, setMap] = useState<MapResponse>();
  const [ownHits, setOwnHits] = useState<Hit[]>([]);
  const [error, setError] = useState<string>();

  useEffect(() => {
    setError(undefined);
    api.map(question).then(setMap, (e: Error) => setError(e.message));
  }, [question, refreshKey]);

  // when the caller doesn't supply hits (e.g. the Map tab), compute them live
  useEffect(() => {
    if (hits || !question?.trim()) {
      setOwnHits([]);
      return;
    }
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      api.retrieve(question, topK, threshold, "vector", false, ctrl.signal).then((r) => setOwnHits(r.hits), () => undefined);
    }, 200);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [hits, question, topK, threshold, refreshKey]);

  if (error) return <p className="text-sm text-rose-700">{error}</p>;
  if (!map)
    return (
      <div className="flex items-center gap-2 text-sm text-slate-400">
        <Spinner /> drawing the map…
      </div>
    );
  return <EmbeddingMap map={map} hits={hits ?? ownHits} onOpen={onOpen} />;
}
