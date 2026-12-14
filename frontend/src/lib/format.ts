export const fmtMs = (ms?: number) =>
  ms === undefined ? "" : ms < 1 ? "<1 ms" : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;

export const fmtNum = (n: number) => n.toLocaleString("en-US");

/** Same thresholds as the CLI: green = strong match, amber = okay, red = weak. */
export function scoreTone(score: number) {
  if (score >= 0.7) return { bar: "bg-emerald-500", text: "text-emerald-700", label: "strong" };
  if (score >= 0.55) return { bar: "bg-amber-400", text: "text-amber-700", label: "fair" };
  return { bar: "bg-rose-400", text: "text-rose-700", label: "weak" };
}

/** Pastel colours to tell neighbouring chunks apart (hex so we can mix them for overlaps). */
export const CHUNK_COLORS = ["#fde68a", "#bfdbfe", "#fbcfe8", "#bbf7d0", "#ddd6fe", "#fed7aa"];
export const chunkColor = (i: number) => CHUNK_COLORS[i % CHUNK_COLORS.length];
