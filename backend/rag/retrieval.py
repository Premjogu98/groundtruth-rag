"""Retrieval strategies: vector, keyword (BM25), hybrid (both, fused), plus optional reranking.

    vector   cosine similarity of embeddings           good at meaning, weak on exact tokens
    keyword  BM25 over words (Postgres full-text)      good at exact tokens ("E-17"), blind to synonyms
    hybrid   both rankings merged with RRF             usually the best of both; chunks containing an
                                                       exact identifier from the question ("MV-683")
                                                       get a third ranking of their own
    + rerank a cross-encoder re-scores the best N      slower, more accurate ordering

Every hit carries the numbers behind its position so the UI can show *why* it ranked:
    score          cosine similarity to the question (always; the min-score threshold uses this)
    vector_rank    position in the vector ranking (None if it wasn't in it)
    keyword_rank   position in the keyword ranking
    keyword_score  BM25 score
    fused_score    RRF score (hybrid only)
    pre_rank       position before reranking
    rerank_score   cross-encoder score (rerank only)
    rank           final position
"""
import math
import re
import time
from collections import Counter, defaultdict

from . import config, db, rerank, techniques

STRATEGIES = ("vector", "keyword", "hybrid")
_WORD = re.compile(r"[A-Za-z0-9]+(?:[-_.][A-Za-z0-9]+)*")  # keeps codes like "E-17" and "CVE-2026-1187" whole


def identifiers(text: str) -> list[str]:
    """Exact identifiers in a question: tokens that mix letters and digits or are long numbers
    ("MV-683", "E-17", "CVE-2026-1187", "ER26500", "4471"). Embeddings capture meaning, not exact
    strings, so for these a verbatim match is much stronger evidence than vector similarity."""
    return [w for w in tokens(text) if re.search(r"\d", w) and (re.search(r"[A-Za-z]", w) or len(w) >= 3)]


def tokens(text: str, limit: int = 40) -> list[str]:
    """Words of a question, de-duplicated, in order."""
    seen: dict[str, None] = {}
    for w in _WORD.findall(text):
        seen.setdefault(w, None)
    return list(seen)[:limit]


def bm25(postings: list[dict], n: int, avgdl: float, k1: float = 1.5, b: float = 0.75) -> dict[int, float]:
    """BM25: sum over query words of  idf(word) * saturating_tf(word, chunk).

    idf       rare words count for more:  ln(1 + (N - df + 0.5) / (df + 0.5))
    tf term   more occurrences help, with diminishing returns (k1), and long chunks are
              discounted relative to the average length (b).
    """
    df = Counter(p["lexeme"] for p in postings)
    scores: dict[int, float] = defaultdict(float)
    for p in postings:
        idf = math.log(1 + (n - df[p["lexeme"]] + 0.5) / (df[p["lexeme"]] + 0.5))
        tf, dl = p["tf"], p["dl"]
        scores[p["id"]] += idf * tf * (k1 + 1) / (tf + k1 * (1 - b + b * dl / (avgdl or 1)))
    return dict(scores)


def rrf(rankings: list[list[int]], k: int = config.RRF_K) -> dict[int, float]:
    """Reciprocal Rank Fusion: each list gives an item 1/(k + rank). Items that rank well in
    several lists win, and the scores of the two searches never need to be comparable."""
    fused: dict[int, float] = defaultdict(float)
    for ranking in rankings:
        for pos, item in enumerate(ranking, 1):
            fused[item] += 1.0 / (k + pos)
    return dict(fused)


def _keyword_rows(conn, question: str, qvec: list[float], depth: int, dims: int | None = None) -> list[dict]:
    data = db.keyword_postings(conn, tokens(question))
    scores = bm25(data["postings"], data["n"], data["avgdl"])
    top = sorted(scores, key=lambda i: (-scores[i], i))[:depth]
    rows = {r["id"]: r for r in db.chunks_by_ids(conn, top, qvec, dims)}
    return [{**rows[i], "keyword_score": scores[i]} for i in top if i in rows]


def retrieve(
    conn,
    question: str,
    qvec: list[float],
    top_k: int,
    strategy: str = "vector",
    use_rerank: bool = False,
    candidates: int = config.RERANK_CANDIDATES,
    dims: int | None = None,
    docs: list[str] | None = None,
    use_mmr: bool = False,
    mmr_lambda: float = 0.7,
    keyword_text: str | None = None,
) -> tuple[list[dict], dict]:
    """Returns (hits in final order, timings in ms)."""
    if strategy not in STRATEGIES:
        raise ValueError(f"unknown strategy {strategy!r}")
    pool_size = max(candidates, top_k) if use_rerank else top_k
    if use_mmr:
        pool_size = max(pool_size, top_k * 4, 20)  # MMR needs alternatives to choose from
    depth = max(pool_size, 20) if strategy == "hybrid" else pool_size  # fusion needs deeper lists
    timings: dict[str, float] = {}

    vec_rows: list[dict] = []
    kw_rows: list[dict] = []
    if strategy in ("vector", "hybrid"):
        t = time.perf_counter()
        vec_rows = db.search(conn, qvec, depth, dims, docs)
        timings["vector_ms"] = (time.perf_counter() - t) * 1000
    if strategy in ("keyword", "hybrid"):
        t = time.perf_counter()
        kw_rows = _keyword_rows(conn, keyword_text or question, qvec, depth * (3 if docs else 1), dims)
        if docs:  # keyword search runs over everything; keep only the chosen documents
            kw_rows = [r for r in kw_rows if r["document"] in docs][:depth]
        timings["keyword_ms"] = (time.perf_counter() - t) * 1000

    merged: dict[int, dict] = {}
    for rank, r in enumerate(vec_rows, 1):
        merged[r["id"]] = {**r, "vector_rank": rank, "keyword_rank": None}
    for rank, r in enumerate(kw_rows, 1):
        merged.setdefault(r["id"], {**r, "vector_rank": None})
        merged[r["id"]].update(keyword_rank=rank, keyword_score=r["keyword_score"])

    if strategy == "hybrid":
        rankings = [[r["id"] for r in vec_rows], [r["id"] for r in kw_rows]]
        # a third ranking: keyword hits that contain an identifier from the question verbatim.
        # Without it, a chunk found only by keyword (vector search can't "see" a code like MV-683)
        # loses to chunks that are merely on-topic and appear in both lists.
        ids = [i.casefold() for i in identifiers(question)]
        if ids:
            exact = [r["id"] for r in kw_rows if any(re.search(rf"(?<![\w-]){re.escape(i)}(?![\w-])", r["content"].casefold()) for i in ids)]
            if exact:
                rankings.append(exact)
        fused = rrf(rankings)
        for i, h in merged.items():
            h["fused_score"] = fused[i]
        ordered = sorted(merged.values(), key=lambda h: (-h["fused_score"], -float(h["score"])))
    elif strategy == "keyword":
        ordered = sorted(merged.values(), key=lambda h: h["keyword_rank"])
    else:
        ordered = sorted(merged.values(), key=lambda h: h["vector_rank"])

    pool = ordered[:pool_size]
    for pre, h in enumerate(pool, 1):
        h["pre_rank"] = pre

    if use_rerank and pool:
        t = time.perf_counter()
        for h, s in zip(pool, rerank.score(question, [h["content"] for h in pool]), strict=True):
            h["rerank_score"] = s
        pool.sort(key=lambda h: -h["rerank_score"])
        timings["rerank_ms"] = (time.perf_counter() - t) * 1000

    if use_mmr and pool:
        t = time.perf_counter()
        vecs = db.vectors_by_ids(conn, [h["id"] for h in pool], dims)
        by_id = {h["id"]: h for h in pool}
        picked = techniques.mmr({h["id"]: float(h["score"]) for h in pool}, vecs, [h["id"] for h in pool], top_k, mmr_lambda)
        for h in pool:
            h["mmr_from"] = h.get("pre_rank")
        pool = [by_id[i] for i in picked]
        timings["mmr_ms"] = (time.perf_counter() - t) * 1000

    hits = pool[:top_k]
    for rank, h in enumerate(hits, 1):
        h["rank"] = rank
        h["score"] = round(float(h["score"]), 4)
        for key, digits in (("keyword_score", 3), ("fused_score", 5), ("rerank_score", 3)):
            if h.get(key) is not None:
                h[key] = round(float(h[key]), digits)
    return hits, {k: round(v, 1) for k, v in timings.items()}
