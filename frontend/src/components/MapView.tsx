import { useEffect, useState, type FormEvent } from "react";
import { MIN_SCORE } from "../lib/defaults";
import type { MapPoint } from "../lib/api";
import { MapPanel } from "./EmbeddingMap";

export function MapView(props: { lastQuestion?: string; refreshKey: string; onOpen: (p: MapPoint) => void }) {
  const { lastQuestion, refreshKey, onOpen } = props;
  const [input, setInput] = useState(lastQuestion ?? "");
  const [question, setQuestion] = useState<string | undefined>(lastQuestion);
  const [topK, setTopK] = useState(4);
  const [threshold, setThreshold] = useState(MIN_SCORE);

  useEffect(() => {
    if (lastQuestion && !question) {
      setInput(lastQuestion);
      setQuestion(lastQuestion);
    }
  }, [lastQuestion, question]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setQuestion(input.trim() || undefined);
  };

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-4">
      <div>
        <h2 className="text-lg font-semibold text-slate-800">Embedding map</h2>
        <p className="text-[13px] leading-relaxed text-slate-500">
          Each chunk is stored as a point in 768-dimensional space. This squashes that space down to 2D (PCA) so you can see it: chunks about similar things end
          up close together, and retrieval is just "find the dots nearest the star". Type a question to drop it onto the map.
        </p>
      </div>
      <form onSubmit={submit} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex gap-2">
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Type a question to place it on the map…"
            className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-[15px] outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
          />
          <button type="submit" className="rounded-lg bg-indigo-600 px-5 font-medium text-white hover:bg-indigo-700">
            Place
          </button>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-slate-600">
          <label className="flex items-center gap-2">
            top-k
            <input type="range" min={1} max={10} value={topK} onChange={(e) => setTopK(+e.target.value)} className="w-24 accent-amber-500" />
            <span className="w-4 font-mono">{topK}</span>
          </label>
          <label className="flex items-center gap-2">
            min score
            <input type="range" min={0} max={0.9} step={0.01} value={threshold} onChange={(e) => setThreshold(+e.target.value)} className="w-24 accent-sky-500" />
            <span className="w-9 font-mono">{threshold === 0 ? "off" : threshold.toFixed(2)}</span>
          </label>
          <span className="text-xs text-slate-400">the lines update live as you drag</span>
        </div>
      </form>
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <MapPanel question={question} topK={topK} threshold={threshold} refreshKey={refreshKey} onOpen={onOpen} />
      </div>
      <p className="text-xs text-slate-400">
        Caution: 2D is a lossy squash. A dot that looks close to the star may not be among the top results, and the other way round. The scores in the list are the truth; the map is
        a picture of them.
      </p>
    </div>
  );
}
