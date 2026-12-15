/**
 * Guided lessons: each one sets up a real run with a problem, asks you to solve it with the
 * Developer controls, then checks your understanding with one question.
 *
 * Goals only look at what retrieval returned (never at the model's wording), so the same settings
 * always give the same result. Every start and solution was measured on the real pipeline;
 * tests/e2e/lessons_test.py solves each lesson in the browser.
 */
import { DEFAULTS, type SimSettings } from "./settings";
import type { SimAnswer, SimDoc } from "./useSimulation";

const HANDBOOK = "aurora-cloud-employee-handbook.md";
const RAILWAY = "meridian-valley-railway-operations-manual.md";

/** One finished retrieval during a lesson: what was asked, with which settings, and what came back. */
export interface Attempt {
  question: string;
  strategy: string;
  topK: number;
  minScore: number;
  rerank: boolean;
  chunkSize: number;
  hits: { content: string; score: number; kept: boolean }[];
  promptTokens: number; // estimated, 4 characters per token
}

export function toAttempt(a: SimAnswer, doc: SimDoc): Attempt {
  return {
    question: a.question,
    strategy: a.request?.strategy ?? "vector",
    topK: a.topK,
    minScore: a.minScore,
    rerank: a.request?.rerank ?? false,
    chunkSize: doc.chunkSize ?? DEFAULTS.chunkSize,
    hits: (a.hits ?? []).map((h) => ({ content: h.content, score: h.score, kept: h.kept })),
    promptTokens: Math.round((a.promptChars ?? 0) / 4),
  };
}

export interface Goal {
  text: string;
  met: (all: Attempt[]) => boolean;
}

export interface Lesson {
  id: string;
  title: string;
  /** what you will understand afterwards: shown in the lesson list */
  learn: string;
  doc: string;
  setup: Partial<SimSettings>;
  /** asked when the lesson starts */
  question: string;
  /** what the first run just showed */
  problem: string;
  goals: Goal[];
  hint: string;
  /** where the controls you need are: step index and button label */
  control: { step: number; label: string };
  /** questions with a one-click run button; none = you write your own */
  runs: string[];
  /** a one-line reading of the latest run */
  status: (a: Attempt) => string;
  quiz: { q: string; options: { text: string; right?: boolean; why: string }[] };
  takeaway: string;
}

const rankOf = (a: Attempt, text: string) => a.hits.findIndex((h) => h.content.includes(text)) + 1;
const inPrompt = (a: Attempt, text: string) => a.hits.some((h) => h.kept && h.content.includes(text));
const allDropped = (a: Attempt) => a.hits.length > 0 && a.hits.every((h) => !h.kept);
const where = (a: Attempt, text: string, name: string) => {
  const r = rankOf(a, text);
  if (!r) return `${name} is not in the top ${a.topK}.`;
  const h = a.hits[r - 1];
  const score = h.score.toFixed(2);
  return h.kept
    ? `${name} is ranked ${r} with a score of ${score} and is in the prompt.`
    : `${name} is ranked ${r}, but its score of ${score} is below the minimum of ${a.minScore.toFixed(2)}, so it was dropped.`;
};

const HOTEL = "What is the hotel limit in London?";
const HOTEL_CHUNK = "€260";
const CODE = "Which extension do I call for incident code MV-683?";
const BIRTHDAY = "Do I get time off for my birthday?";
const BIRTHDAY_CHUNK = "extra day off on their birthday";
const FRANCE = "What is the capital of France?";
const CLAIMS = "When do delay compensation claims have to be submitted?";
const CLAIMS_CHUNK = "within 28 days of the journey";

export const LESSONS: Lesson[] = [
  {
    id: "meaning",
    title: "Search by meaning",
    learn: "Why a question can find text that shares none of its key words",
    doc: HANDBOOK,
    setup: { strategy: "vector" },
    question: HOTEL,
    problem: "The handbook says the nightly limit for hotels is €260 in London. Your question used nearly the same words, so finding it was no surprise. Does it still work with different words?",
    goals: [
      {
        text: "Find the same chunk, ranked 1st, without using the words hotel, night or limit",
        met: (all) => all.some((a) => !/hotel|night|limit/i.test(a.question) && a.strategy === "vector" && rankOf(a, HOTEL_CHUNK) === 1),
      },
    ],
    hint: "Describe the situation instead, for example: How expensive can my room be on a trip to London?",
    control: { step: 5, label: "Write your question" },
    runs: [],
    status: (a) => where(a, HOTEL_CHUNK, "The hotel chunk"),
    quiz: {
      q: "Why did your reworded question find that chunk?",
      options: [
        { text: "The database has a list of synonyms", why: "There is no synonym list. The search only compares numbers." },
        { text: "Text with a similar meaning gets similar numbers, so the two vectors point the same way", right: true, why: "The embedding model turned both into 768 numbers, and similar meanings land close together." },
        { text: "The language model read the whole handbook", why: "The language model only sees the few chunks the search picked. It runs after the search." },
      ],
    },
    takeaway: "Embeddings compare meaning, not words, so people can ask in their own words.",
  },
  {
    id: "exact",
    title: "When meaning is not enough",
    learn: "Why vector search misses exact codes, and what fixes it",
    doc: RAILWAY,
    setup: { strategy: "vector" },
    question: CODE,
    problem: "The manual does list MV-683, but vector search returned 4 other chunks. To an embedding, all incident codes look alike.",
    goals: [{ text: "Get the chunk that contains MV-683 into the prompt, with the same question", met: (all) => all.some((a) => a.question === CODE && inPrompt(a, "MV-683")) }],
    hint: "Try a search strategy that also matches exact words. Keyword and Hybrid both do.",
    control: { step: 5, label: "Open search strategy" },
    runs: [CODE],
    status: (a) => `${a.strategy[0].toUpperCase()}${a.strategy.slice(1)} search: ${where(a, "MV-683", "the MV-683 chunk")}`,
    quiz: {
      q: "Your users ask about error codes and also ask in everyday language. Which search suits them best?",
      options: [
        { text: "Vector only", why: "It handles everyday language, but you just saw it miss an exact code." },
        { text: "Keyword only", why: "It finds codes, but misses questions that use different words from the document." },
        { text: "Hybrid: run both and merge the rankings", right: true, why: "Vector search covers rewording; keyword search covers codes and names." },
      ],
    },
    takeaway: "Use hybrid search when documents contain codes, names or part numbers. It is the Simulation's default.",
  },
  {
    id: "chunk-size",
    title: "Chunks that are too big",
    learn: "Why a chunk that holds the answer can still score badly",
    doc: HANDBOOK,
    setup: { chunkSize: 3000, overlap: 0 },
    question: HOTEL,
    problem: "With 3,000-character chunks the right chunk still came first, but it scored too low to be used. The model got no context at all.",
    goals: [
      {
        text: "Find a chunk size that gets the hotel chunk into the prompt, with the minimum score at 0.55 or higher",
        met: (all) => all.some((a) => a.question === HOTEL && a.minScore >= 0.55 && inPrompt(a, HOTEL_CHUNK)),
      },
    ],
    hint: "Go smaller. Sizes from 200 to 1,000 characters score well above 0.55.",
    control: { step: 2, label: "Open chunk size" },
    runs: [HOTEL],
    status: (a) => `${a.chunkSize.toLocaleString()}-character chunks: ${where(a, HOTEL_CHUNK, "the hotel chunk")}`,
    quiz: {
      q: "Why did the big chunk score lower, even though it contains the answer?",
      options: [
        { text: "The embedding model cannot read 3,000 characters", why: "It can. The problem is how much one vector has to describe." },
        { text: "Its one vector covers hotels, flights, laptops and more, so it matches no single topic well", right: true, why: "A chunk gets one vector however long it is. The more topics it covers, the blurrier that vector." },
        { text: "Longer chunks are slower to search", why: "Speed does not change the score. What the vector describes does." },
      ],
    },
    takeaway: "One chunk should cover about one topic. 400 to 1,000 characters is a good place to start.",
  },
  {
    id: "top-k",
    title: "Top-k and reranking",
    learn: "Two ways to rescue an answer that is found but not ranked first",
    doc: HANDBOOK,
    setup: { topK: 1 },
    question: BIRTHDAY,
    problem: "With top-k 1 only the best-ranked chunk is used, and it is the wrong one. The birthday rule is ranked just below, so the model never sees it.",
    goals: [
      { text: "Get the birthday chunk into the prompt by raising top-k, with rerank off", met: (all) => all.some((a) => a.question === BIRTHDAY && !a.rerank && a.topK > 1 && inPrompt(a, BIRTHDAY_CHUNK)) },
      { text: "Now do it with top-k 1, by turning rerank on", met: (all) => all.some((a) => a.question === BIRTHDAY && a.rerank && a.topK === 1 && inPrompt(a, BIRTHDAY_CHUNK)) },
    ],
    hint: "Top-k 2 is enough for the first goal. For the second, set top-k back to 1 and tick “Rerank with a cross-encoder”.",
    control: { step: 5, label: "Open top-k and rerank" },
    runs: [BIRTHDAY],
    status: (a) => `Top-k ${a.topK}, rerank ${a.rerank ? "on" : "off"}: ${where(a, BIRTHDAY_CHUNK, "the birthday chunk")}`,
    quiz: {
      q: "What does reranking do that the first search does not?",
      options: [
        { text: "It reads the question and each chunk together, then scores how well they fit", right: true, why: "That is more accurate but slower, so it only re-scores the best 20 candidates." },
        { text: "It searches more documents", why: "It searches nothing new. It re-orders candidates the first search already found." },
        { text: "It rewrites the question", why: "That is query rewriting, a different technique." },
      ],
    },
    takeaway: "Raising top-k is cheap but adds noise to the prompt. Reranking costs time but puts better matches first.",
  },
  {
    id: "min-score",
    title: "Knowing when to stay silent",
    learn: "How a minimum score keeps irrelevant text out of the prompt",
    doc: HANDBOOK,
    setup: { minScore: 0 },
    question: FRANCE,
    problem: "The handbook says nothing about France, yet 4 chunks went into the prompt. Search always returns the closest chunks, even when nothing is close.",
    goals: [
      { text: "Raise the minimum score until the France question gets no chunks", met: (all) => all.some((a) => a.question === FRANCE && allDropped(a)) },
      {
        text: "With that same minimum score, the hotel question must still get its chunk",
        met: (all) => all.some((a) => a.question === HOTEL && inPrompt(a, HOTEL_CHUNK) && all.some((b) => b.question === FRANCE && b.minScore === a.minScore && allDropped(b))),
      },
    ],
    hint: "The best France score is about 0.53 and the hotel chunk scores 0.66. Pick a number between them, then run both questions.",
    control: { step: 5, label: "Open minimum score" },
    runs: [FRANCE, HOTEL],
    status: (a) => {
      const kept = a.hits.filter((h) => h.kept).length;
      const best = Math.max(0, ...a.hits.map((h) => h.score));
      return `“${a.question}” at minimum ${a.minScore.toFixed(2)}: best score ${best.toFixed(2)}, ${kept} of ${a.hits.length} chunks used.`;
    },
    quiz: {
      q: "You switch to a different embedding model. What should you do with the minimum score?",
      options: [
        { text: "Keep it: 0.55 means 55% relevant in any model", why: "A score is not a percentage of relevance, and each model spreads its scores differently." },
        { text: "Measure again with questions you know the answers to", right: true, why: "Scores only compare within one model, so find the gap between good and off-topic questions again." },
        { text: "Set it to 0 to be safe", why: "Then every off-topic question sends irrelevant text to the model, as you saw at the start." },
      ],
    },
    takeaway: "Search always returns something. A minimum score, tuned for your model, keeps the irrelevant results out.",
  },
  {
    id: "context",
    title: "Less context, same answer",
    learn: "Why sending more text to the model is not better",
    doc: RAILWAY,
    setup: { chunkSize: 3000, overlap: 150, topK: 10, minScore: 0 },
    question: CLAIMS,
    problem: "This prompt is thousands of tokens long, for a question that needs one sentence. Every token costs time, and money on a paid model.",
    goals: [
      {
        text: "Get the prompt under 1,000 tokens with the claims rule still in it",
        met: (all) => all.some((a) => a.question === CLAIMS && a.promptTokens > 0 && a.promptTokens < 1000 && inPrompt(a, CLAIMS_CHUNK)),
      },
    ],
    hint: "Lower top-k, use smaller chunks, or raise the minimum score. Top-k 1 is enough here, because the right chunk is ranked first.",
    control: { step: 5, label: "Open top-k" },
    runs: [CLAIMS],
    status: (a) => `About ${a.promptTokens.toLocaleString()} tokens in the prompt. ${where(a, CLAIMS_CHUNK, "The claims rule")}`,
    quiz: {
      q: "What is the main risk of always sending as much text as fits?",
      options: [
        { text: "None, more context always helps", why: "Extra text adds cost and delay, and unrelated text can mislead the model." },
        { text: "It is slower, costs more, and buries the one sentence that matters", right: true, why: "And past the limit, Ollama silently cuts the prompt, so the right text can disappear." },
        { text: "The database fills up", why: "The prompt is not stored in the database." },
      ],
    },
    takeaway: "Good retrieval sends the smallest context that contains the answer.",
  },
];

/* ------------------------------------------------------------------ progress */

const KEY = "groundtruth-rag:lessons";

export function loadDone(): string[] {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(s) ? s.filter((id) => LESSONS.some((l) => l.id === id)) : [];
  } catch {
    return [];
  }
}

export const saveDone = (ids: string[]) => localStorage.setItem(KEY, JSON.stringify(ids));
