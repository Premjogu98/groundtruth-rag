"""Advanced retrieval techniques, each optional and each small enough to read in one go.

    query rewriting   the LLM rewrites a chatty question into a short search query
    HyDE              the LLM writes a *hypothetical answer*; we search with that instead,
                      because an answer looks more like the chunks than a question does
    MMR               Maximal Marginal Relevance: pick chunks that are relevant AND different
                      from each other, so the prompt isn't five near-copies of one paragraph
    grounding check   after generation, check each cited sentence against the chunks it cites
"""
import re

import numpy as np

from . import config, ollama

REWRITE_SYSTEM = (
    "Rewrite the user's question as a short search query for a document search engine. "
    "Keep names, numbers and codes exactly. Reply with the query only, no quotes."
)
HYDE_SYSTEM = (
    "Write a short passage (2-3 sentences) that could plausibly answer the question, as if quoted "
    "from a company document. Invent specifics if needed; it is only used to search. Reply with the passage only."
)


def complete(system: str, user: str, max_tokens: int = 120, model: str | None = None) -> str:
    """One short, non-streamed LLM call."""
    parts = []
    for msg in ollama.chat_stream([{"role": "system", "content": system}, {"role": "user", "content": user}],
                                  temperature=0.0, model=model, max_tokens=max_tokens):
        parts.append(msg.get("message", {}).get("content", ""))
    return "".join(parts).strip().strip('"')


def transform_query(question: str, mode: str, model: str | None = None) -> tuple[str, str]:
    """Returns (text to embed, text for keyword search)."""
    if mode == "rewrite":
        q = complete(REWRITE_SYSTEM, question, 60, model) or question
        return config.EMBED_QUERY_PREFIX + q, q
    if mode == "hyde":
        passage = complete(HYDE_SYSTEM, question, 160, model) or question
        # the passage is document-like, so it is embedded as a document
        return config.EMBED_DOC_PREFIX + passage, question
    return config.EMBED_QUERY_PREFIX + question, question


def mmr(query_sim: dict[int, float], vectors: dict[int, np.ndarray], order: list[int], k: int, lam: float) -> list[int]:
    """Greedy MMR. Each pick maximises  lam * sim(query, d) - (1 - lam) * max sim(d, already picked).
    lam = 1 is plain relevance order; lam = 0 is maximum diversity."""
    picked: list[int] = []
    pool = [i for i in order if i in vectors]
    while pool and len(picked) < k:
        def score(i: int) -> float:
            redundancy = max((float(vectors[i] @ vectors[j]) for j in picked), default=0.0)
            return lam * query_sim[i] - (1 - lam) * redundancy
        best = max(pool, key=score)
        picked.append(best)
        pool.remove(best)
    return picked


_SENT = re.compile(r"(?<=[.!?])\s+")
_CITE = re.compile(r"\[(\d+)\]")
_NUM = re.compile(r"\d[\d,.]*\d|\d")
_STOP = set("the a an and or of to in on for with is are was were be by as at it this that from your you our we can may".split())


def _words(text: str) -> set[str]:
    return {w for w in re.findall(r"[a-z0-9€$£%]+", text.lower()) if w not in _STOP and len(w) > 2}


def grounding(answer: str, kept: list[dict]) -> list[dict]:
    """Check each sentence of the answer against the chunks it cites.

    supported     every number in the sentence appears in a cited chunk, and most of its words do
    weak          it cites a chunk, but a number is missing from it or few words overlap
    uncited       a factual-looking sentence with no [n]
    abstained     the model said it doesn't know (the honest outcome when context is missing)
    """
    out = []
    # models often write "… €260. [1]": move citations in front of the full stop so they stay with their sentence
    text = re.sub(r"([.!?])\s*((?:\[\d+\]\s*)+)", lambda m: " " + m.group(2).strip() + m.group(1) + " ", answer.strip())
    for raw in _SENT.split(text):
        s = raw.strip()
        if not s:
            continue
        if re.search(r"(don.?t|do not) know", s, re.I):
            out.append({"text": s, "cites": [], "verdict": "abstained"})
            continue
        cites = sorted({int(n) for n in _CITE.findall(s)})
        plain = _CITE.sub("", s)
        if not cites:
            out.append({"text": s, "cites": [], "verdict": "uncited"})
            continue
        sources = " ".join(kept[n - 1]["content"] for n in cites if 0 < n <= len(kept))
        if not sources:
            out.append({"text": s, "cites": cites, "verdict": "weak", "reason": "cites a source number that wasn't in the prompt"})
            continue
        missing = [n for n in _NUM.findall(plain) if n.rstrip(".,") not in sources]
        words = _words(plain)
        overlap = len(words & _words(sources)) / (len(words) or 1)
        ok = not missing and overlap >= 0.5
        reason = (f"numbers not in the cited text: {', '.join(missing)}" if missing
                  else f"only {overlap:.0%} of its words appear in the cited text" if not ok else "")
        out.append({"text": s, "cites": cites, "verdict": "supported" if ok else "weak",
                    "overlap": round(overlap, 2), "reason": reason})
    return out
