"""The two RAG pipelines, written as generators of step events.

Every step yields an event dict:
    {"step": "<name>", "ms": <duration>, "data": {...what happened...}}

Phase 1: the CLI prints these events.
Phase 2: FastAPI streams the very same events to the browser (SSE), so the UI
can animate each step. The pipeline code itself never changes.

INGEST:  parse -> chunk -> embed -> store
QUERY :  embed_query -> retrieve -> prompt -> generate (token, token, ...) -> done
"""
import time
from collections.abc import Iterator
from pathlib import Path

from . import config, db, ollama, retrieval, techniques
from .chunker import chunk_text
from .parser import load_text
from .prompt import build_messages, build_messages_no_rag

Event = dict


def mark_kept(hits: list[dict], threshold: float) -> list[dict]:
    """Round scores and flag which hits clear the similarity threshold.
    Dropped hits stay in the list (the UI greys them out) but never reach the prompt."""
    return [{**h, "score": round(float(h["score"]), 4), "kept": float(h["score"]) >= threshold} for h in hits]


def _event(step: str, t0: float, **data) -> Event:
    return {"step": step, "ms": round((time.perf_counter() - t0) * 1000, 1), "data": data}


def _preview(text: str, n: int = 120) -> str:
    text = " ".join(text.split())
    return text if len(text) <= n else text[: n - 1] + "…"


# --------------------------------------------------------------------------- #
# INGESTION: how a document becomes searchable
# --------------------------------------------------------------------------- #
def ingest_file(
    conn,
    path: Path,
    chunk_size: int = config.CHUNK_SIZE,
    overlap: int = config.CHUNK_OVERLAP,
    name: str | None = None,
    mode: str = "smart",
) -> Iterator[Event]:
    """`name` overrides the document name (used for uploads, which live in a temp dir)."""
    doc_name = name or path.name
    source = f"upload:{name}" if name else str(path.resolve())

    # 1. PARSE: file -> plain text
    t0 = time.perf_counter()
    text = load_text(path)
    yield _event("parse", t0, file=doc_name, chars=len(text), preview=_preview(text, 200))
    if not text:
        yield _event("skip", t0, file=doc_name, reason="no extractable text")
        return

    # 2. CHUNK: text -> overlapping pieces
    t0 = time.perf_counter()
    chunks = chunk_text(text, chunk_size, overlap, mode)
    yield _event(
        "chunk", t0,
        count=len(chunks), chunk_size=chunk_size, overlap=overlap, mode=mode,
        chunks=[{**c.to_dict(), "chars": len(c.text), "preview": _preview(c.text, 80)} for c in chunks],
    )

    # 3. EMBED: each chunk -> a vector of numbers that captures its meaning
    t0 = time.perf_counter()
    vectors: list[list[float]] = []
    for i in range(0, len(chunks), config.EMBED_BATCH):
        batch = chunks[i : i + config.EMBED_BATCH]
        vectors += ollama.embed([config.EMBED_DOC_PREFIX + c.text for c in batch])
        yield _event("embed_progress", t0, done=len(vectors), total=len(chunks))
    yield _event(
        "embed", t0,
        model=config.EMBED_MODEL, count=len(vectors), dims=len(vectors[0]),
        sample=[round(x, 4) for x in vectors[0][:8]],
        # the first numbers of each chunk's vector, so the UI can draw real "fingerprints"
        samples=[[round(x, 3) for x in v[:12]] for v in vectors[:64]],
    )

    # 4. STORE: text + vector + metadata -> PostgreSQL/pgvector
    t0 = time.perf_counter()
    doc_id = db.save_document(conn, doc_name, source, text, chunks, vectors)
    yield _event("store", t0, document_id=doc_id, chunks=len(chunks))


# --------------------------------------------------------------------------- #
# QUERY: how an answer is produced
# --------------------------------------------------------------------------- #
def answer(
    conn,
    question: str,
    top_k: int = config.TOP_K,
    use_rag: bool = True,
    temperature: float = config.TEMPERATURE,
    threshold: float = config.MIN_SCORE,
    strategy: str = "vector",
    use_rerank: bool = False,
    dims: int | None = None,
    system_prompt: str | None = None,
    model: str | None = None,
    max_tokens: int | None = None,
    query_mode: str = "none",
    use_mmr: bool = False,
    mmr_lambda: float = 0.7,
    docs: list[str] | None = None,
    check_grounding: bool = False,
) -> Iterator[Event]:
    t_total = time.perf_counter()
    kept: list[dict] = []  # the hits that actually go into the prompt

    if use_rag:
        # 1. EMBED QUERY: question -> vector (same model as the documents!)
        keyword_text = question
        if query_mode in ("rewrite", "hyde"):
            # 0. TRANSFORM: let the LLM turn the question into something easier to search with
            t0 = time.perf_counter()
            embedded_text, keyword_text = techniques.transform_query(question, query_mode, model)
            yield _event("transform", t0, mode=query_mode, text=embedded_text.split(": ", 1)[-1])
        else:
            embedded_text = config.EMBED_QUERY_PREFIX + question
        t0 = time.perf_counter()
        qvec = ollama.embed([embedded_text])[0]
        yield _event(
            "embed_query", t0,
            model=config.EMBED_MODEL, text=embedded_text, dims=dims or len(qvec), full_dims=len(qvec),
            sample=[round(x, 4) for x in qvec[:8]],
        )

        # 2. RETRIEVE: find the chunks whose vectors point the same way
        t0 = time.perf_counter()
        found, timings = retrieval.retrieve(conn, question, qvec, top_k, strategy, use_rerank, dims=dims, docs=docs,
                                            use_mmr=use_mmr, mmr_lambda=mmr_lambda, keyword_text=keyword_text)
        hits = mark_kept(found, threshold)
        kept = [h for h in hits if h["kept"]]
        yield _event("retrieve", t0, top_k=top_k, threshold=threshold, strategy=strategy, dims=dims or config.EMBED_DIM,
                     mmr=use_mmr, docs=docs,
                     rerank=use_rerank, timings=timings, hits=hits)

        # 3. AUGMENT: paste the chunks that passed the threshold into the prompt
        t0 = time.perf_counter()
        messages = build_messages(question, kept, system_prompt)
    else:
        t0 = time.perf_counter()
        messages = build_messages_no_rag(question)
    yield _event("prompt", t0, messages=messages, chars=sum(len(m["content"]) for m in messages), num_ctx=config.NUM_CTX,
                 prompt_limit=config.PROMPT_LIMIT)

    # 4. GENERATE: the LLM writes the answer, token by token
    t0 = time.perf_counter()
    parts: list[str] = []
    final: dict = {}
    for msg in ollama.chat_stream(messages, temperature, model, max_tokens):
        token = msg.get("message", {}).get("content", "")
        if token:
            parts.append(token)
            yield {"step": "token", "ms": 0, "data": {"text": token}}
        if msg.get("done"):
            final = msg

    eval_count = final.get("eval_count", 0)
    eval_secs = final.get("eval_duration", 0) / 1e9
    yield _event(
        "generate", t0,
        model=model or config.LLM_MODEL,
        answer="".join(parts),
        prompt_tokens=final.get("prompt_eval_count", 0),
        output_tokens=eval_count,
        tokens_per_sec=round(eval_count / eval_secs, 1) if eval_secs else None,
    )
    if check_grounding and use_rag:
        t0 = time.perf_counter()
        yield _event("grounding", t0, sentences=techniques.grounding("".join(parts), kept))
    yield _event("done", t_total, used_rag=use_rag, sources=len(kept))
