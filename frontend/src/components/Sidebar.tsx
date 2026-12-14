import { useEffect, useRef, useState } from "react";
import type { AppConfig, DocumentSummary } from "../lib/api";
import { fmtNum } from "../lib/format";
import { Spinner } from "./ui";

interface Props {
  config?: AppConfig;
  docs: DocumentSummary[];
  activeDoc?: number;
  ingesting: boolean;
  onUpload: (files: File[], chunkSize: number, overlap: number) => void;
  onSamples: (chunkSize: number, overlap: number) => void;
  onOpenDoc: (id: number) => void;
  onDelete: (id: number) => void;
  onReset: () => void;
}

export function Sidebar(p: Props) {
  const [files, setFiles] = useState<File[]>([]);
  const [chunkSize, setChunkSize] = useState(800);
  const [overlap, setOverlap] = useState(150);
  const [drag, setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!p.config) return;
    setChunkSize(p.config.defaults.chunk_size);
    setOverlap(p.config.defaults.overlap);
  }, [p.config]);

  const accept = p.config?.supported_files ?? [".txt", ".md", ".pdf"];
  const addFiles = (list: FileList | null) => {
    const ok = [...(list ?? [])].filter((f) => accept.some((ext) => f.name.toLowerCase().endsWith(ext)));
    setFiles((prev) => [...prev, ...ok.filter((f) => !prev.some((x) => x.name === f.name))]);
  };
  const invalid = chunkSize < 50 || overlap < 0 || overlap >= chunkSize;

  return (
    <aside className="flex w-80 shrink-0 flex-col gap-5 overflow-y-auto border-r border-slate-200 bg-white p-4">
      <section>
        <h2 className="mb-2 text-xs font-semibold tracking-wider text-slate-500 uppercase">Add documents</h2>
        <div
          onClick={() => input.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            addFiles(e.dataTransfer.files);
          }}
          className={`cursor-pointer rounded-lg border-2 border-dashed px-3 py-5 text-center text-sm transition ${
            drag ? "border-indigo-400 bg-indigo-50 text-indigo-700" : "border-slate-300 text-slate-500 hover:border-slate-400"
          }`}
        >
          Drop files or <span className="font-medium text-indigo-600">browse</span>
          <div className="mt-0.5 text-xs text-slate-400">{accept.join(" ")}</div>
          <input
            ref={input}
            type="file"
            multiple
            accept={accept.join(",")}
            className="hidden"
            onChange={(e) => {
              addFiles(e.target.files);
              e.target.value = "";
            }}
          />
        </div>
        {files.length > 0 && (
          <ul className="mt-2 space-y-1 text-sm">
            {files.map((f) => (
              <li key={f.name} className="flex items-center gap-2 rounded bg-slate-50 px-2 py-1">
                <span className="truncate text-slate-700">{f.name}</span>
                <span className="ml-auto shrink-0 text-xs text-slate-400">{Math.ceil(f.size / 1024)} KB</span>
                <button type="button" onClick={() => setFiles(files.filter((x) => x !== f))} className="text-slate-400 hover:text-rose-600" aria-label={`remove ${f.name}`}>
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="mt-3 grid grid-cols-2 gap-2 text-xs text-slate-500">
          <label title="Maximum characters per chunk">
            chunk size
            <input type="number" min={50} step={50} value={chunkSize} onChange={(e) => setChunkSize(+e.target.value)} className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1 font-mono text-sm text-slate-800" />
          </label>
          <label title="Characters shared by neighbouring chunks">
            overlap
            <input type="number" min={0} step={10} value={overlap} onChange={(e) => setOverlap(+e.target.value)} className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1 font-mono text-sm text-slate-800" />
          </label>
        </div>
        {invalid && <p className="mt-1 text-xs text-rose-600">chunk size ≥ 50 and 0 ≤ overlap &lt; chunk size</p>}

        <div className="mt-3 flex gap-2">
          <button
            type="button"
            disabled={!files.length || p.ingesting || invalid}
            onClick={() => {
              p.onUpload(files, chunkSize, overlap);
              setFiles([]);
            }}
            className="flex-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Ingest {files.length > 0 && files.length}
          </button>
          <button
            type="button"
            disabled={p.ingesting || invalid}
            onClick={() => p.onSamples(chunkSize, overlap)}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
            title="Ingest the bundled sample documents (data/samples)"
          >
            Load samples
          </button>
        </div>
        <p className="mt-2 text-xs leading-relaxed text-slate-400">
          Re-ingesting a file with the same name replaces it, so try different chunk sizes and compare.
        </p>
      </section>

      <section className="min-h-0">
        <div className="mb-2 flex items-center">
          <h2 className="text-xs font-semibold tracking-wider text-slate-500 uppercase">Documents · {p.docs.length}</h2>
          {p.ingesting && <Spinner tone="violet" />}
          {p.docs.length > 0 && (
            <button
              type="button"
              onClick={() => confirm("Delete ALL documents and chunks?") && p.onReset()}
              className="ml-auto text-xs text-slate-400 hover:text-rose-600"
            >
              delete all
            </button>
          )}
        </div>
        {p.docs.length === 0 && <p className="text-sm text-slate-400">None yet.</p>}
        <ul className="space-y-1">
          {p.docs.map((d) => (
            <li key={d.id} className="group flex items-center">
              <button
                type="button"
                onClick={() => p.onOpenDoc(d.id)}
                className={`min-w-0 flex-1 rounded-lg px-2.5 py-1.5 text-left ${p.activeDoc === d.id ? "bg-indigo-50 text-indigo-800" : "hover:bg-slate-50"}`}
              >
                <div className="truncate text-sm font-medium">{d.name}</div>
                <div className="text-xs text-slate-400">
                  {d.chunks} chunks · {fmtNum(d.chars)} chars
                </div>
              </button>
              <button
                type="button"
                onClick={() => confirm(`Delete “${d.name}”?`) && p.onDelete(d.id)}
                className="px-2 text-slate-300 opacity-0 group-hover:opacity-100 hover:text-rose-600"
                aria-label={`delete ${d.name}`}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      </section>
    </aside>
  );
}
