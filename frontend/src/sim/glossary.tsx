/**
 * The glossary: one entry per step, each explaining one RAG term with a number from the user's
 * own run. Entries for steps not reached yet are shown greyed out. Which steps were visited is
 * kept in localStorage so the glossary survives a refresh.
 */
import { useEffect, useState } from "react";
import type { SimAnswer, SimDoc } from "./useSimulation";

export interface Term {
  term: string;
  what: string;
  fact: (doc?: SimDoc, answer?: SimAnswer) => string;
}

/** One entry per step, in step order. */
export const TERMS: Term[] = [
  { term: "Document", what: "Your own source of truth. RAG answers from it, not from the model's memory.", fact: (d) => (d ? `${d.name}: ${(d.text ?? "").length.toLocaleString()} characters` : "Upload one to see its size") },
  { term: "Parser", what: "Pulls plain text out of a file. No fonts, no layout.", fact: (d) => (d?.ms.parse != null ? `Parsed in ${d.ms.parse} ms` : "—") },
  { term: "Chunk", what: "A small piece of the text. Search finds pieces, not whole files.", fact: (d) => (d?.chunks.length ? `${d.chunks.length} chunks of up to ${d.chunkSize ?? 800} characters` : "—") },
  { term: "Embedding", what: "A list of numbers that captures meaning. Similar text gets similar numbers.", fact: (d) => (d?.embed ? `${d.embed.dims} numbers per chunk` : "768 numbers per chunk") },
  { term: "Vector database", what: "Stores every embedding so the closest ones can be found fast.", fact: (d) => (d?.points.length ? `${d.points.length} points stored` : "—") },
  { term: "Question", what: "Asked in plain language. Everything after this happens per question.", fact: (_d, a) => (a ? `"${a.question}"` : "—") },
  { term: "Query embedding", what: "The question goes through the same model, so it can be compared with the chunks.", fact: () => "Same model as the chunks" },
  { term: "Similarity search", what: "Finds the chunks whose numbers point the same way as the question's.", fact: (_d, a) => (a?.hits ? `${a.hits.filter((h) => h.kept).length} of ${a.hits.length} chunks passed the score threshold` : "—") },
  { term: "Augmented prompt", what: "Rules, the chosen chunks and the question, combined into one prompt for the model.", fact: () => "Answer only from the context, cite [n]" },
  { term: "LLM", what: "Generates the answer token by token from the prompt.", fact: (_d, a) => (a?.answer ? `${a.answer.split(/\s+/).length} words generated` : "—") },
  { term: "Citation", what: "Points back to the chunk an answer came from, so it can be checked.", fact: (_d, a) => (a?.answer ? `${(a.answer.match(/\[\d+\]/g) ?? []).length} citation(s)` : "—") },
];

const KEY = "groundtruth-rag:glossary";
const load = (): number[] => {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(s) ? s.filter((n) => typeof n === "number") : [];
  } catch {
    return [];
  }
};

/** The steps the user has visited so far. */
export function useVisited(step: number) {
  const [seen, setSeen] = useState<number[]>(load);
  useEffect(() => {
    setSeen((s) => (s.includes(step) ? s : [...s, step]));
  }, [step]);
  useEffect(() => {
    localStorage.setItem(KEY, JSON.stringify(seen));
  }, [seen]);
  return seen;
}

export function GlossaryButton({ seen, onOpen }: { seen: number[]; onOpen: () => void }) {
  return (
    <button type="button" className="glossbtn" onClick={onOpen}>
      Glossary <span title="RAG terms unlocked so far">{seen.length} of {TERMS.length} terms</span>
    </button>
  );
}

export function Glossary(props: { seen: number[]; doc?: SimDoc; answer?: SimAnswer; onClose: () => void }) {
  const { seen, doc, answer, onClose } = props;
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="codex" role="dialog" aria-modal="true" aria-label="RAG glossary" onClick={onClose}>
      <div className="codex__book" onClick={(e) => e.stopPropagation()}>
        <div className="codex__head">
          <h2>RAG glossary</h2>
          <span>One term per step. The numbers come from your own run.</span>
          <button type="button" className="codex__close" aria-label="Close" onClick={onClose}>×</button>
        </div>
        <div className="codex__grid">
          {TERMS.map((c, i) => {
            const open = seen.includes(i);
            return (
              <div key={c.term} className={`ccard ${open ? "" : "is-locked"}`} style={{ ["--i" as string]: i }}>
                <div className="ccard__num">{String(i + 1).padStart(2, "0")}</div>
                <b>{c.term}</b>
                <p>{c.what}</p>
                {open ? <small>{c.fact(doc, answer)}</small> : <p>Not reached yet.</p>}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
