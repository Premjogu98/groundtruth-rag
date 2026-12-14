import { useEffect, useMemo, useState } from "react";
import { api, type ChunkRow, type DocumentDetail } from "../lib/api";
import { chunkColor, fmtNum } from "../lib/format";
import { ChunkMap, Spinner } from "./ui";

interface Segment {
  start: number;
  end: number;
  chunks: number[]; // indexes of the chunks covering this piece of text
}

/** Cut the text at every chunk boundary so overlapping regions become their own segments. */
function segment(text: string, chunks: ChunkRow[]): Segment[] {
  const cuts = new Set([0, text.length]);
  for (const c of chunks) cuts.add(c.start_char).add(c.end_char);
  const points = [...cuts].sort((a, b) => a - b);
  const segs: Segment[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [start, end] = [points[i], points[i + 1]];
    segs.push({ start, end, chunks: chunks.filter((c) => c.start_char <= start && c.end_char >= end).map((c) => c.chunk_index) });
  }
  return segs;
}

function background(chunks: number[], dim: boolean) {
  if (!chunks.length) return undefined;
  const [a, b] = [chunkColor(chunks[0]), chunkColor(chunks[chunks.length - 1])];
  const bg = chunks.length === 1 ? a : `repeating-linear-gradient(135deg, ${a} 0 5px, ${b} 5px 10px)`;
  return { background: bg, opacity: dim ? 0.35 : 1 };
}

export function DocumentView(props: { id: number; chunk?: number; onDelete: (id: number) => void }) {
  const { id, onDelete } = props;
  const [doc, setDoc] = useState<DocumentDetail>();
  const [error, setError] = useState<string>();
  const [selected, setSelected] = useState<number | undefined>(props.chunk);

  useEffect(() => {
    setDoc(undefined);
    setError(undefined);
    api.document(id).then(setDoc, (e: Error) => setError(e.message));
  }, [id]);
  useEffect(() => setSelected(props.chunk), [props.chunk, id]);

  // scroll the selected chunk into view once the text is rendered
  useEffect(() => {
    if (doc && selected !== undefined)
      document.getElementById(`chunk-start-${selected}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [doc, selected]);

  const segments = useMemo(() => (doc ? segment(doc.content, doc.chunks) : []), [doc]);

  if (error) return <p className="mx-auto max-w-4xl rounded-lg bg-rose-50 px-4 py-3 text-rose-800">{error}</p>;
  if (!doc)
    return (
      <div className="mx-auto flex max-w-4xl items-center gap-2 text-slate-500">
        <Spinner /> loading document…
      </div>
    );

  const sel = doc.chunks.find((c) => c.chunk_index === selected);
  const prev = sel && doc.chunks.find((c) => c.chunk_index === sel.chunk_index - 1);
  const overlapPrev = sel && prev ? Math.max(0, prev.end_char - sel.start_char) : 0;
  const starts = new Map(doc.chunks.map((c) => [c.start_char, c.chunk_index]));

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <h2 className="text-lg font-semibold text-slate-800">{doc.name}</h2>
        <span className="text-sm text-slate-500">
          {fmtNum(doc.content.length)} chars · {doc.chunks.length} chunks · ingested {new Date(doc.created_at).toLocaleString()}
        </span>
        <button
          type="button"
          onClick={() => confirm(`Delete “${doc.name}” and its ${doc.chunks.length} chunks?`) && onDelete(doc.id)}
          className="ml-auto rounded-lg border border-rose-200 px-3 py-1 text-sm text-rose-700 hover:bg-rose-50"
        >
          Delete
        </button>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
          <span>Each colour is one chunk. Click any chunk to select it.</span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-3 w-6 rounded-sm" style={{ background: `repeating-linear-gradient(135deg, ${chunkColor(0)} 0 5px, ${chunkColor(1)} 5px 10px)` }} />
            striped = overlap (this text is in two chunks)
          </span>
        </div>
        <ChunkMap
          chunks={doc.chunks.map((c) => ({ index: c.chunk_index, start: c.start_char, end: c.end_char }))}
          total={doc.content.length}
          selected={selected}
          onSelect={setSelected}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-[1fr_20rem]">
        <div className="max-h-[70vh] overflow-auto rounded-xl border border-slate-200 bg-white p-5 font-mono text-[13px] leading-6 whitespace-pre-wrap text-slate-800 shadow-sm">
          {segments.map((s) => (
            <span
              key={s.start}
              id={starts.has(s.start) ? `chunk-start-${starts.get(s.start)}` : undefined}
              onClick={() => s.chunks.length && setSelected(s.chunks.includes(selected ?? -1) ? selected : s.chunks[s.chunks.length - 1])}
              className={`rounded-sm ${s.chunks.length ? "cursor-pointer" : ""} ${selected !== undefined && s.chunks.includes(selected) ? "font-semibold" : ""}`}
              style={background(s.chunks, selected !== undefined && !s.chunks.includes(selected))}
            >
              {doc.content.slice(s.start, s.end)}
            </span>
          ))}
        </div>

        <aside className="flex flex-col gap-3">
          {sel ? (
            <div className="rounded-xl border border-slate-200 bg-white p-4 text-sm shadow-sm">
              <div className="mb-2 flex items-center gap-2">
                <span className="inline-block size-3 rounded-sm" style={{ background: chunkColor(sel.chunk_index) }} />
                <b className="text-slate-800">Chunk #{sel.chunk_index}</b>
                <button type="button" onClick={() => setSelected(undefined)} className="ml-auto text-xs text-slate-400 hover:text-slate-600">
                  clear
                </button>
              </div>
              <dl className="grid grid-cols-2 gap-y-1 text-slate-600">
                <dt className="text-slate-400">characters</dt>
                <dd className="font-mono">{sel.content.length}</dd>
                <dt className="text-slate-400">offsets</dt>
                <dd className="font-mono">
                  {sel.start_char}–{sel.end_char}
                </dd>
                <dt className="text-slate-400">overlap w/ #{sel.chunk_index - 1}</dt>
                <dd className="font-mono">{prev ? `${overlapPrev} chars` : "—"}</dd>
              </dl>
              <p className="mt-3 text-xs text-slate-400">
                This exact text was embedded as one vector and is what gets pasted into the prompt when retrieved.
              </p>
            </div>
          ) : (
            <p className="rounded-xl border border-dashed border-slate-300 p-4 text-sm text-slate-500">Select a chunk to see its details.</p>
          )}
          <ol className="max-h-[50vh] space-y-1 overflow-auto">
            {doc.chunks.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  onClick={() => setSelected(c.chunk_index)}
                  className={`flex w-full items-start gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs ${
                    selected === c.chunk_index ? "border-slate-700 bg-white" : "border-transparent hover:bg-white"
                  }`}
                >
                  <span className="mt-0.5 inline-block size-3 shrink-0 rounded-sm" style={{ background: chunkColor(c.chunk_index) }} />
                  <span className="font-mono text-slate-500">#{c.chunk_index}</span>
                  <span className="line-clamp-2 text-slate-600">{c.content}</span>
                </button>
              </li>
            ))}
          </ol>
        </aside>
      </div>
    </div>
  );
}
