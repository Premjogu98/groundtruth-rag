import type { ReactNode } from "react";
import type { FileProgress, IngestState } from "../hooks/useIngest";
import { chunkColor, fmtMs, fmtNum } from "../lib/format";
import { ChunkMap, EventLog, Spinner, Stepper, VectorBars } from "./ui";

export function IngestView({ state, onOpenDoc }: { state: IngestState; onOpenDoc: (id: number) => void }) {
  if (!state.label)
    return (
      <div className="mx-auto max-w-4xl rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center text-slate-500">
        Nothing ingested yet in this session. Add files on the left, or click <b>Load samples</b>, then watch each one go
        through <b>parse → chunk → embed → store</b>.
      </div>
    );

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-4">
      <div className="flex items-center gap-3">
        <h2 className="text-lg font-semibold text-slate-800">Ingesting {state.label}</h2>
        {state.running ? (
          <Spinner tone="violet" />
        ) : (
          state.totalMs !== undefined && <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-500">{fmtMs(state.totalMs)}</span>
        )}
      </div>
      <p className="-mt-2 text-[13px] text-slate-500">
        Ingestion makes documents searchable. The text is split into overlapping chunks, each chunk is turned into a vector, and
        text + vector are stored in PostgreSQL (pgvector). This happens once per document, not per question.
      </p>
      {state.error && <p className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-800">{state.error}</p>}
      {state.files.map((f, i) => (
        <FileCard key={i} f={f} onOpenDoc={onOpenDoc} />
      ))}
      <EventLog events={state.events} />
    </div>
  );
}

function FileCard({ f, onOpenDoc }: { f: FileProgress; onOpenDoc: (id: number) => void }) {
  const total = f.chunks.length;
  return (
    <section className="enter rounded-xl border border-slate-200 bg-white shadow-sm">
      <header className="flex items-center gap-3 border-b border-slate-100 px-4 py-2.5">
        <h3 className="truncate font-semibold text-slate-800">{f.name}</h3>
        {f.documentId !== undefined && (
          <button type="button" onClick={() => onOpenDoc(f.documentId!)} className="ml-auto text-sm font-medium text-indigo-600 hover:underline">
            View chunks in document →
          </button>
        )}
      </header>
      <div className="space-y-4 p-4">
        <Stepper
          compact
          steps={[
            { key: "parse", label: "Parse", tone: "slate", status: f.status.parse, ms: f.ms.parse },
            { key: "chunk", label: "Chunk", tone: "pink", status: f.status.chunk, ms: f.ms.chunk },
            { key: "embed", label: "Embed", tone: "violet", status: f.status.embed, ms: f.ms.embed },
            { key: "store", label: "Store", tone: "teal", status: f.status.store, ms: f.ms.store },
          ]}
        />
        {f.error && <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800">{f.error}</p>}
        {f.skipped && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">Skipped: {f.skipped}</p>}

        {f.chars !== undefined && (
          <Row label="1 · Parse" tone="text-slate-600">
            {fmtNum(f.chars)} characters of plain text extracted.
            {f.preview && <div className="mt-1 line-clamp-2 font-mono text-xs text-slate-400">“{f.preview}”</div>}
          </Row>
        )}

        {total > 0 && (
          <Row label="2 · Chunk" tone="text-pink-600">
            <div className="mb-2">
              <b>{total}</b> chunks of up to {f.chunkSize} characters, each sharing {f.overlap} characters with its neighbour so
              facts on a boundary aren't cut in half.
            </div>
            <ChunkMap chunks={f.chunks} total={f.chars ?? 1} />
            <div className="mt-2 flex flex-wrap gap-1.5">
              {f.chunks.map((c) => (
                <span
                  key={c.index}
                  title={c.text}
                  className="cursor-help rounded border border-black/10 px-1.5 py-0.5 font-mono text-[11px] text-slate-700"
                  style={{ background: chunkColor(c.index) }}
                >
                  #{c.index} · {c.chars}
                </span>
              ))}
            </div>
          </Row>
        )}

        {f.status.embed !== "pending" && f.status.embed !== "skipped" && (
          <Row label="3 · Embed" tone="text-violet-600">
            <div className="mb-2 flex items-center gap-3">
              <div className="h-2 w-48 rounded-full bg-slate-100">
                <div className="h-full rounded-full bg-violet-500 transition-all" style={{ width: `${total ? (f.embedDone / total) * 100 : 0}%` }} />
              </div>
              <span className="font-mono text-xs text-slate-500">
                {f.embedDone}/{total} vectors {f.embed && `· ${f.embed.model}`}
              </span>
            </div>
            {f.embed && (
              <>
                <div className="mb-1 text-xs text-slate-400">chunk #0 as a vector:</div>
                <VectorBars sample={f.embed.sample} dims={f.embed.dims} />
              </>
            )}
          </Row>
        )}

        {f.documentId !== undefined && (
          <Row label="4 · Store" tone="text-teal-600">
            Saved as document <b>#{f.documentId}</b> with {total} rows in the <code className="rounded bg-slate-100 px-1">chunks</code>{" "}
            table (text + offsets + vector), indexed with HNSW for fast similarity search.
          </Row>
        )}
      </div>
    </section>
  );
}

function Row({ label, tone, children }: { label: string; tone: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[6rem_1fr] gap-3 text-sm text-slate-600">
      <div className={`pt-0.5 text-xs font-semibold tracking-wide uppercase ${tone}`}>{label}</div>
      <div>{children}</div>
    </div>
  );
}
