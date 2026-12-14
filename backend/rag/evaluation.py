"""Measure retrieval quality.

An evaluation question says: "for this question, the answer lives in <expected_doc> and
the retrieved chunk should contain <snippet>". Matching on a text snippet (not a chunk id)
means the same question set works for any chunk size.

Metrics, per configuration, over all questions:
    hit@k   share of questions whose answer shows up in the top k chunks (k = 1, 3, 5)
    MRR     mean reciprocal rank: 1 if the answer is ranked 1st, 1/2 if 2nd, ... 0 if missing
            (looked at the top 10 only)

This measures the *retrieval* step only. No LLM is involved, so a run is fast and deterministic.
"""
import json
import re
import time
import uuid
from collections import defaultdict
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

from . import config, db, ollama, retrieval
from .chunker import chunk_text

MAX_K = 10  # every configuration is evaluated on its top 10


def norm(s: str) -> str:
    return re.sub(r"\s+", " ", s).casefold()


def is_hit(hit: dict, q: dict) -> bool:
    return hit["document"] == q["expected_doc"] and norm(q["snippet"]) in norm(hit["content"])


def first_rank(hits: list[dict], q: dict) -> int | None:
    return next((i for i, h in enumerate(hits, 1) if is_hit(h, q)), None)


def summarize(ranks: list[int | None], times: list[float]) -> dict:
    n = len(ranks) or 1
    return {
        "n": len(ranks),
        "hit1": sum(r is not None and r <= 1 for r in ranks) / n,
        "hit3": sum(r is not None and r <= 3 for r in ranks) / n,
        "hit5": sum(r is not None and r <= 5 for r in ranks) / n,
        "mrr": sum(1 / r for r in ranks if r) / n,
        "avg_ms": sum(times) / (len(times) or 1),
    }


# ----------------------------------------------------------------- questions
def list_questions(conn) -> list[dict]:
    return conn.execute("SELECT id, question, expected_doc, snippet, builtin FROM eval_questions ORDER BY id").fetchall()


def seed_questions(conn) -> int:
    """Load the built-in questions (data/eval/questions.json). Returns how many were added or updated."""
    path = Path(config.DATA_DIR) / "eval" / "questions.json"
    items = json.loads(path.read_text(encoding="utf-8"))
    for it in items:
        conn.execute(
            """INSERT INTO eval_questions (question, expected_doc, snippet, builtin) VALUES (%s, %s, %s, true)
               ON CONFLICT (question) DO UPDATE SET expected_doc = EXCLUDED.expected_doc,
                                                    snippet = EXCLUDED.snippet, builtin = true""",
            (it["question"], it["expected_doc"], it["snippet"]),
        )
    return len(items)


def add_question(conn, question: str, expected_doc: str, snippet: str) -> dict:
    return conn.execute(
        """INSERT INTO eval_questions (question, expected_doc, snippet) VALUES (%s, %s, %s)
           ON CONFLICT (question) DO UPDATE SET expected_doc = EXCLUDED.expected_doc, snippet = EXCLUDED.snippet
           RETURNING id, question, expected_doc, snippet, builtin""",
        (question, expected_doc, snippet),
    ).fetchone()


def delete_question(conn, qid: int) -> bool:
    return conn.execute("DELETE FROM eval_questions WHERE id = %s", (qid,)).rowcount > 0


# -------------------------------------------------------------- shadow index
@contextmanager
def shadow_index(docs: list[dict], chunk_size: int, overlap: int):
    """A throwaway copy of the index, chunked differently, in its own Postgres schema.

    The real tables are never touched: the schema is created, filled by the same code the
    real ingest uses, queried with the same retrieval code, then dropped.
    Yields (connection, number_of_chunks).
    """
    name = f"eval_{uuid.uuid4().hex[:10]}"
    conn = db.connect()
    try:
        conn.execute(f'CREATE SCHEMA "{name}"')
        conn.execute(f'SET search_path = "{name}", public')
        db.init_schema(conn)
        total = 0
        for d in docs:
            chunks = chunk_text(d["content"], chunk_size, overlap)
            vecs: list[list[float]] = []
            for i in range(0, len(chunks), config.EMBED_BATCH):
                vecs += ollama.embed([config.EMBED_DOC_PREFIX + c.text for c in chunks[i : i + config.EMBED_BATCH]])
            db.save_document(conn, d["name"], d["source_path"], d["content"], chunks, vecs)
            total += len(chunks)
        yield conn, total
    finally:
        try:
            conn.execute("SET search_path = public")
            conn.execute(f'DROP SCHEMA IF EXISTS "{name}" CASCADE')
        finally:
            conn.close()


def drop_orphan_schemas() -> int:
    """Remove throwaway schemas left behind by a crash mid-run."""
    with db.connect() as conn:
        names = [r["schema_name"] for r in conn.execute(
            "SELECT schema_name FROM information_schema.schemata WHERE schema_name LIKE 'eval\\_%'").fetchall()]
        for n in names:
            conn.execute(f'DROP SCHEMA IF EXISTS "{n}" CASCADE')
    return len(names)


# ---------------------------------------------------------------------- run
def evaluate_config(conn, questions: list[dict], qvecs: dict[int, list[float]], cfg: dict) -> tuple[dict, list[dict]]:
    rows, ranks, times = [], [], []
    for q in questions:
        t = time.perf_counter()
        hits, _ = retrieval.retrieve(conn, q["question"], qvecs[q["id"]], MAX_K, cfg["strategy"], cfg["rerank"])
        ms = (time.perf_counter() - t) * 1000
        rank = first_rank(hits, q)
        ranks.append(rank)
        times.append(ms)
        top = hits[0] if hits else None
        rows.append({
            "id": q["id"], "rank": rank, "ms": round(ms, 1),
            "top": {"document": top["document"], "chunk_index": top["chunk_index"],
                    "preview": " ".join(top["content"].split())[:140]} if top else None,
        })
    return summarize(ranks, times), rows


def run(configs: list[dict]) -> Iterator[dict]:
    """Evaluate every configuration; yields SSE-style events: start, index, config..., done."""
    t_total = time.perf_counter()
    with db.connect() as conn:
        all_questions = list_questions(conn)
        docs = conn.execute("SELECT id, name, source_path, content FROM documents ORDER BY id").fetchall()
        present = {d["name"] for d in docs}
        questions = [q for q in all_questions if q["expected_doc"] in present]
        skipped = [q["id"] for q in all_questions if q["expected_doc"] not in present]
        yield {"step": "start", "ms": 0, "data": {
            "configs": len(configs), "questions": len(questions), "skipped": skipped, "documents": len(docs)}}
        if not questions:
            yield {"step": "error", "ms": 0, "data": {"message": "No evaluation questions match the ingested documents."}}
            return

        # embed each question once; every configuration reuses it
        qvecs: dict[int, list[float]] = {}
        for i in range(0, len(questions), config.EMBED_BATCH):
            batch = questions[i : i + config.EMBED_BATCH]
            for q, v in zip(batch, ollama.embed([config.EMBED_QUERY_PREFIX + q["question"] for q in batch]), strict=True):
                qvecs[q["id"]] = v

        groups: dict[tuple, list[dict]] = defaultdict(list)  # configs that share a chunking share an index
        for cfg in configs:
            groups[(cfg.get("chunk_size"), cfg.get("overlap"))].append(cfg)

        for (size, overlap), members in groups.items():
            t0 = time.perf_counter()
            if size is None:
                n_chunks = conn.execute("SELECT count(*) AS n FROM chunks").fetchone()["n"]
                yield {"step": "index", "ms": 0, "data": {"chunk_size": None, "overlap": None, "chunks": n_chunks, "live": True}}
                for cfg in members:
                    yield _config_event(cfg, n_chunks, *evaluate_config(conn, questions, qvecs, cfg))
            else:
                yield {"step": "index_building", "ms": 0, "data": {"chunk_size": size, "overlap": overlap}}
                with shadow_index(docs, size, overlap) as (sconn, n_chunks):
                    yield {"step": "index", "ms": round((time.perf_counter() - t0) * 1000, 1),
                           "data": {"chunk_size": size, "overlap": overlap, "chunks": n_chunks, "live": False}}
                    for cfg in members:
                        yield _config_event(cfg, n_chunks, *evaluate_config(sconn, questions, qvecs, cfg))

    yield {"step": "done", "ms": round((time.perf_counter() - t_total) * 1000, 1), "data": {"configs": len(configs)}}


def _config_event(cfg: dict, n_chunks: int, summary: dict, rows: list[dict]) -> dict:
    return {"step": "config", "ms": 0, "data": {**cfg, "chunks": n_chunks, "summary": summary, "rows": rows}}
