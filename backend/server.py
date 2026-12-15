"""Phase 2: HTTP API that streams every RAG step as Server-Sent Events (SSE).

The pipeline in rag/pipeline.py already yields one event per step. This file just
turns those events into SSE so a browser can watch them arrive one by one:

    event: retrieve
    data: {"step": "retrieve", "ms": 2.1, "data": {"hits": [...]}}
    <blank line = end of event>

Run (inside the backend container this starts automatically):
    uvicorn server:app --host 0.0.0.0 --port 8000 --reload
Interactive docs: http://localhost:8000/docs
"""
import json
import logging
import re
import tempfile
import threading
import time
from contextlib import asynccontextmanager
from collections.abc import Generator, Iterator
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, ValidationError, field_validator, model_validator

from typing import Literal

from rag import chunker, config, db, evaluation, ollama, parser, pipeline, projection, prompt, rerank, retrieval, techniques
from rag.chunker import MODES, chunk_text
from rag.prompt import SYSTEM_RAG
from rag.parser import SUPPORTED, find_files

log = logging.getLogger("uvicorn.error")


def _warmup() -> None:
    for attempt in range(1, 13):  # Ollama may still be starting: retry for ~1 minute
        try:
            ollama.warmup()
            log.info("models warmed up: %s, %s", config.EMBED_MODEL, config.LLM_MODEL)
            rerank.score("warmup", ["warmup"])
            log.info("reranker ready: %s", config.RERANK_MODEL)
            return
        except Exception as e:
            log.info("model warmup attempt %d failed (%s), retrying…", attempt, e)
            time.sleep(5)
    log.warning("model warmup gave up: the first request will be slow")  # not fatal


def _prepare_db() -> None:
    """Idempotent: adds the Phase 5 columns/tables to a database made by an older version."""
    try:
        with db.connect() as conn:
            db.init_schema(conn)
        dropped = evaluation.drop_orphan_schemas()
        if dropped:
            log.info("removed %d leftover evaluation schema(s)", dropped)
    except Exception as e:
        log.warning("database preparation failed: %s", e)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    _prepare_db()
    threading.Thread(target=_warmup, daemon=True).start()  # don't block startup
    yield


app = FastAPI(
    lifespan=lifespan,
    title="groundtruth-rag",
    version="0.2.0",
    description="A transparent, fully local RAG pipeline. Streaming endpoints emit one SSE event per step.",
)
app.add_middleware(
    CORSMiddleware,  # lets the Vite dev server (another port = another origin) call this API
    allow_origins=config.CORS_ORIGINS,
    allow_methods=["*"],
    allow_headers=["*"],
)


# --------------------------------------------------------------------------- #
# SSE helpers
# --------------------------------------------------------------------------- #
def sse(event: dict) -> str:
    return f"event: {event['step']}\ndata: {json.dumps(event, default=str)}\n\n"


_END = object()


def stream(events: Generator[dict, None, None]) -> StreamingResponse:
    """Wrap a pipeline generator as an SSE response.

    The pipeline is synchronous (httpx + psycopg block), so each step runs in a
    worker thread. The `finally` matters: when the client disconnects, Starlette
    stops reading but would never *close* a sync generator, leaving the request to
    Ollama open and the GPU generating tokens nobody reads. events.close() raises
    GeneratorExit inside the pipeline, which exits its `with` blocks: the Ollama
    HTTP stream is closed (generation aborts) and the DB connection is released.
    """

    async def gen():
        try:
            while (ev := await run_in_threadpool(next, events, _END)) is not _END:
                yield sse(ev)
        except Exception as e:  # tell the client what broke instead of silently cutting the stream
            yield sse({"step": "error", "ms": 0, "data": {"message": f"{type(e).__name__}: {e}"}})
        finally:
            events.close()

    return StreamingResponse(
        gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


# --------------------------------------------------------------------------- #
# Request models (validation errors become HTTP 422 automatically)
# --------------------------------------------------------------------------- #
class AskRequest(BaseModel):
    question: str = Field(min_length=1, max_length=2000)
    top_k: int = Field(config.TOP_K, ge=1, le=20)
    use_rag: bool = True
    temperature: float = Field(config.TEMPERATURE, ge=0, le=2)
    threshold: float = Field(config.MIN_SCORE, ge=0, le=1, description="drop retrieved chunks scoring below this (0 = keep all)")
    strategy: Literal["vector", "keyword", "hybrid"] = "vector"
    rerank: bool = Field(False, description="re-score the best candidates with a cross-encoder")
    dims: int = Field(config.EMBED_DIM, ge=32, le=config.EMBED_DIM,
                      description="compare only the first N embedding numbers (Matryoshka truncation)")
    system_prompt: str | None = Field(None, max_length=4000, description="replace the default RAG instructions")
    model: str | None = Field(None, max_length=200, description="Ollama chat model; default from config")
    max_tokens: int | None = Field(None, ge=16, le=4096, description="stop the answer after this many tokens")
    query_mode: Literal["none", "rewrite", "hyde"] = Field("none", description="LLM query rewriting or HyDE before search")
    mmr: bool = Field(False, description="diversify the chunks with Maximal Marginal Relevance")
    mmr_lambda: float = Field(0.7, ge=0, le=1, description="1 = pure relevance, 0 = pure diversity")
    doc_filter: list[str] | None = Field(None, max_length=50, description="search only these documents (by name)")
    check_grounding: bool = Field(False, description="check each cited sentence against its sources")

    @field_validator("question")
    @classmethod
    def not_blank(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("question is empty")
        return v.strip()


DIMS = (64, 128, 256, 512, 768)  # Matryoshka prefixes nomic-embed-text was trained for


class ChunkParams(BaseModel):
    chunk_size: int = Field(config.CHUNK_SIZE, ge=50, le=8000)
    overlap: int = Field(config.CHUNK_OVERLAP, ge=0)
    mode: Literal["smart", "fixed", "sentence"] = "smart"

    @model_validator(mode="after")
    def overlap_smaller(self):
        if self.overlap >= self.chunk_size:
            raise ValueError("overlap must be smaller than chunk_size")
        return self


# --------------------------------------------------------------------------- #
# Info endpoints
# --------------------------------------------------------------------------- #
@app.get("/api/health", tags=["info"])
def health():
    """Is everything the pipeline needs up and ready?"""
    status = {"database": "ok", "ollama": "ok", "models": {}, "loaded": [],
              "reranker": {"model": config.RERANK_MODEL, "loaded": rerank.is_loaded()}}
    try:
        with db.connect() as conn:
            conn.execute("SELECT 1")
    except Exception as e:
        status["database"] = f"error: {e}"
    try:
        have = ollama.list_models()
        status["loaded"] = ollama.loaded_models()  # in GPU memory = fast; otherwise first call loads it
        for m in (config.EMBED_MODEL, config.LLM_MODEL):
            status["models"][m] = "ok" if (m in have or f"{m}:latest" in have) else "missing: run `python cli.py setup`"
    except Exception as e:
        status["ollama"] = f"error: {e}"
    status["ok"] = (
        status["database"] == "ok" and status["ollama"] == "ok"
        and all(v == "ok" for v in status["models"].values())
    )
    return status


@app.get("/api/models", tags=["info"])
def list_models():
    """Chat models installed in Ollama (embedding models left out). Pull more with `ollama pull <name>`."""
    try:
        names = ollama.list_models()
    except Exception as e:  # Ollama down: the UI just shows the default
        raise HTTPException(503, f"Ollama unavailable: {e}")
    return {"default": config.LLM_MODEL, "models": [n for n in names if "embed" not in n]}


@app.get("/api/config", tags=["info"])
def get_config():
    """Models and default parameters, so the UI can pre-fill its controls."""
    return {
        "embed_model": config.EMBED_MODEL,
        "embed_dim": config.EMBED_DIM,
        "llm_model": config.LLM_MODEL,
        "defaults": {
            "chunk_size": config.CHUNK_SIZE,
            "overlap": config.CHUNK_OVERLAP,
            "top_k": config.TOP_K,
            "temperature": config.TEMPERATURE,
            "threshold": config.MIN_SCORE,
            "system_prompt": SYSTEM_RAG,
        },
        "chunk_modes": list(MODES),
        "num_ctx": config.NUM_CTX,
        "prompt_limit": config.PROMPT_LIMIT,
        "dims_options": list(DIMS),
        "rerank_model": config.RERANK_MODEL,
        "strategies": list(retrieval.STRATEGIES),
        "supported_files": sorted(SUPPORTED),
        "max_upload_mb": config.MAX_UPLOAD_MB,
    }


# --------------------------------------------------------------------------- #
# Documents
# --------------------------------------------------------------------------- #
@app.get("/api/documents", tags=["documents"])
def list_documents():
    with db.connect() as conn:
        return db.list_documents(conn)


@app.get("/api/documents/{doc_id}", tags=["documents"])
def get_document(doc_id: int):
    """Full text + chunk offsets: what the UI needs to highlight chunks in the source."""
    with db.connect() as conn:
        doc = db.get_document(conn, doc_id)
        if not doc:
            raise HTTPException(404, "document not found")
        doc["chunks"] = db.get_chunks(conn, doc_id)
    return doc


@app.delete("/api/documents/{doc_id}", tags=["documents"])
def delete_document(doc_id: int):
    with db.connect() as conn:
        if not db.delete_document(conn, doc_id):
            raise HTTPException(404, "document not found")
    return {"deleted": doc_id}


@app.post("/api/reset", tags=["documents"])
def reset():
    with db.connect() as conn:
        db.reset(conn)
    return {"reset": True}


# --------------------------------------------------------------------------- #
# Streaming pipelines
# --------------------------------------------------------------------------- #
def _ingest_events(files: list[tuple[str, Path]], params: ChunkParams) -> Iterator[dict]:
    t0 = time.perf_counter()
    ok = 0
    with db.connect() as conn:
        for i, (name, path) in enumerate(files, 1):
            yield {"step": "file", "ms": 0, "data": {"name": name, "index": i, "total": len(files)}}
            try:
                for ev in pipeline.ingest_file(conn, path, params.chunk_size, params.overlap, name=name, mode=params.mode):
                    yield ev
                    ok += ev["step"] == "store"
            except Exception as e:  # one bad file shouldn't stop the others
                yield {"step": "error", "ms": 0, "data": {"file": name, "message": f"{type(e).__name__}: {e}"}}
    yield {"step": "done", "ms": round((time.perf_counter() - t0) * 1000, 1),
           "data": {"files": len(files), "ingested": ok}}


@app.post("/api/ingest", tags=["pipeline"], response_class=StreamingResponse)
async def ingest_upload(
    files: list[UploadFile] = File(..., description=".txt, .md or .pdf"),
    chunk_size: int = Form(config.CHUNK_SIZE),
    overlap: int = Form(config.CHUNK_OVERLAP),
):
    """Upload documents. Streams events: file, parse, chunk, embed_progress, embed, store, ..., done."""
    try:
        params = ChunkParams(chunk_size=chunk_size, overlap=overlap)
    except ValidationError as e:
        raise HTTPException(422, "; ".join(err["msg"].removeprefix("Value error, ") for err in e.errors()))

    uploads: list[tuple[str, bytes]] = []
    for f in files:
        name = Path(f.filename or "").name  # strip any client-supplied directories
        if Path(name).suffix.lower() not in SUPPORTED:
            raise HTTPException(400, f"{name or '(no name)'}: unsupported type, use {', '.join(sorted(SUPPORTED))}")
        data = await f.read()  # read now: the upload is closed once the response starts
        if len(data) > config.MAX_UPLOAD_MB * 1024 * 1024:
            raise HTTPException(413, f"{name}: larger than {config.MAX_UPLOAD_MB} MB")
        uploads.append((name, data))

    def events():
        with tempfile.TemporaryDirectory() as tmp:
            paths = []
            for name, data in uploads:
                p = Path(tmp) / name
                p.write_bytes(data)
                paths.append((name, p))
            yield from _ingest_events(paths, params)

    return stream(events())


def _demo_files() -> list[Path]:
    """Documents the simulation offers: ./data/demo first (larger, made for the walkthrough), then ./data/samples."""
    return find_files(Path(config.DATA_DIR) / "demo") + find_files(Path(config.DATA_DIR) / "samples")


@app.get("/api/samples", tags=["documents"])
def list_samples():
    """File names of the bundled documents a visitor can try (./data/demo and ./data/samples)."""
    return [f.name for f in _demo_files()]


@app.post("/api/ingest/samples", tags=["pipeline"], response_class=StreamingResponse)
def ingest_samples(params: ChunkParams | None = None, name: str | None = None):
    """Ingest the sample documents from ./data/samples (same events as /api/ingest).
    Pass ?name=<file> to ingest just one of the files listed by /api/samples."""
    params = params or ChunkParams()
    if name is None:
        files = find_files(Path(config.DATA_DIR) / "samples")
        if not files:
            raise HTTPException(404, f"no sample files in {config.DATA_DIR}/samples")
    else:
        files = [f for f in _demo_files() if f.name == name]
        if not files:
            raise HTTPException(404, f"no sample file named {name!r}")
    return stream(_ingest_events([(f.name, f) for f in files], params))


@app.post("/api/ask", tags=["pipeline"], response_class=StreamingResponse)
def ask(req: AskRequest):
    """Ask a question. Streams events: embed_query, retrieve, prompt, token..., generate, done.
    With use_rag=false the first two are skipped (the bare LLM answers)."""

    def events():
        with db.connect() as conn:
            yield from pipeline.answer(conn, req.question, req.top_k, req.use_rag, req.temperature, req.threshold,
                                  req.strategy, req.rerank, req.dims, req.system_prompt, req.model, req.max_tokens,
                                  req.query_mode, req.mmr, req.mmr_lambda, req.doc_filter or None, req.check_grounding)

    return stream(events())


# --------------------------------------------------------------------------- #
# Phase 4: experiment endpoints (no LLM involved, so they answer in milliseconds)
# --------------------------------------------------------------------------- #
class RetrieveRequest(BaseModel):
    question: str = Field(min_length=1, max_length=2000)
    top_k: int = Field(config.TOP_K, ge=1, le=20)
    threshold: float = Field(config.MIN_SCORE, ge=0, le=1)
    strategy: Literal["vector", "keyword", "hybrid"] = "vector"
    rerank: bool = False
    dims: int = Field(config.EMBED_DIM, ge=32, le=config.EMBED_DIM)
    mmr: bool = False
    mmr_lambda: float = Field(0.7, ge=0, le=1)
    doc_filter: list[str] | None = Field(None, max_length=50)

    @field_validator("question")
    @classmethod
    def not_blank(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("question is empty")
        return v.strip()


@app.post("/api/retrieve", tags=["experiments"])
def retrieve(req: RetrieveRequest):
    """Retrieval only (embed + search), no LLM. Lets the UI re-run retrieval live while you drag sliders."""
    t0 = time.perf_counter()
    qvec = ollama.embed([config.EMBED_QUERY_PREFIX + req.question])[0]
    with db.connect() as conn:
        found, timings = retrieval.retrieve(conn, req.question, qvec, req.top_k, req.strategy, req.rerank, dims=req.dims,
                                            docs=req.doc_filter or None, use_mmr=req.mmr, mmr_lambda=req.mmr_lambda)
        hits = pipeline.mark_kept(found, req.threshold)
    return {"hits": hits, "threshold": req.threshold, "top_k": req.top_k, "strategy": req.strategy,
            "rerank": req.rerank, "dims": req.dims, "timings": timings, "ms": round((time.perf_counter() - t0) * 1000, 1)}


class MapRequest(BaseModel):
    question: str | None = Field(None, max_length=2000)
    dims: Literal[2, 3] = 2


@app.post("/api/map", tags=["experiments"])
def embedding_map(req: MapRequest):
    """2D or 3D (PCA) positions of every chunk, plus the question if given, in the same coordinate system."""
    with db.connect() as conn:
        rows = db.all_chunk_vectors(conn)
    qvec = None
    if req.question and req.question.strip():
        qvec = ollama.embed([config.EMBED_QUERY_PREFIX + req.question.strip()])[0]
    proj = projection.project([r["embedding"] for r in rows], qvec, req.dims)
    return {
        "points": [
            {
                "id": r["id"], "document_id": r["document_id"], "document": r["document"],
                "chunk_index": r["chunk_index"], "x": xy[0], "y": xy[1], **({"z": xy[2]} if req.dims == 3 else {}),
                "preview": " ".join(r["content"].split())[:160],
            }
            for r, xy in zip(rows, proj["points"], strict=True)
        ],
        "query": dict(zip("xyz", proj["query"])) if proj["query"] else None,
        "explained": proj["explained"],
    }


class ChunkPreviewRequest(ChunkParams):
    doc_id: int


@app.post("/api/chunk-preview", tags=["experiments"])
def chunk_preview(req: ChunkPreviewRequest):
    """How would this document be chunked with other settings? Nothing is stored or embedded."""
    with db.connect() as conn:
        doc = db.get_document(conn, req.doc_id)
    if not doc:
        raise HTTPException(404, "document not found")
    chunks = chunk_text(doc["content"], req.chunk_size, req.overlap, req.mode)
    return {
        "total": len(doc["content"]),
        "chunks": [{"index": c.index, "start": c.start, "end": c.end, "chars": len(c.text)} for c in chunks],
    }


@app.post("/api/documents/{doc_id}/rechunk", tags=["experiments"], response_class=StreamingResponse)
def rechunk_document(doc_id: int, params: ChunkParams):
    """Re-chunk and re-embed a stored document with new settings (same SSE events as /api/ingest).
    The document keeps its name but gets a new id."""
    with db.connect() as conn:
        doc = db.get_document(conn, doc_id)
    if not doc:
        raise HTTPException(404, "document not found")

    def events():
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "content.txt"
            path.write_text(doc["content"], encoding="utf-8")
            yield from _ingest_events([(doc["name"], path)], params)

    return stream(events())


# --------------------------------------------------------------------------- #
# Learning aids: the code behind each step, and a quick per-document evaluation
# --------------------------------------------------------------------------- #
_CODE = {
    "upload": [("rag/parser.py", parser.load_text)],
    "read": [("rag/parser.py", parser.load_text), ("rag/parser.py", parser.clean)],
    "chunk": [("rag/chunker.py", chunker.chunk_text), ("rag/chunker.py", chunker._find_break)],
    "embed": [("rag/ollama.py", ollama.embed)],
    "store": [("rag/db.py", db.save_document)],
    "ask": [("rag/pipeline.py", pipeline.answer)],
    "embed_q": [("rag/techniques.py", techniques.transform_query), ("rag/ollama.py", ollama.embed)],
    "search": [("rag/db.py", db.search), ("rag/retrieval.py", retrieval.rrf), ("rag/retrieval.py", retrieval.bm25),
               ("rag/techniques.py", techniques.mmr)],
    "augment": [("rag/prompt.py", prompt.build_messages), ("rag/prompt.py", prompt.format_context)],
    "generate": [("rag/ollama.py", ollama.chat_stream)],
    "answer": [("rag/techniques.py", techniques.grounding)],
}


@app.get("/api/code", tags=["learning"])
def code():
    """The real source of the functions behind each Simulation step (read live from this server)."""
    import inspect
    out = {}
    for step, fns in _CODE.items():
        out[step] = [{"file": f, "name": fn.__name__, "code": inspect.getsource(fn)} for f, fn in fns]
    out["augment"].insert(0, {"file": "rag/prompt.py", "name": "SYSTEM_RAG", "code": f'SYSTEM_RAG = """{prompt.SYSTEM_RAG}"""\n'})
    return out


class QuickEvalQuestionsRequest(BaseModel):
    doc_id: int
    n: int = Field(6, ge=2, le=12)


QUESTION_SYSTEM = ("Write ONE short, specific question that this text answers. Use its own names and numbers. "
                   "Reply with the question only.")


@app.post("/api/quick-eval/questions", tags=["learning"])
def quick_eval_questions(req: QuickEvalQuestionsRequest):
    """Let the LLM write one test question per sampled chunk. The chunk's key sentence becomes the
    'snippet' the right search result must contain, so the questions survive re-chunking."""
    with db.connect() as conn:
        doc = db.get_document(conn, req.doc_id)
        if not doc:
            raise HTTPException(404, "document not found")
        chunks = db.get_chunks(conn, req.doc_id)
    usable = [c for c in chunks if len(c["content"]) > 120] or chunks
    step = max(1, len(usable) // req.n)
    picked = usable[::step][: req.n]
    out = []
    for c in picked:
        q = techniques.complete(QUESTION_SYSTEM, c["content"][:1500], 60)
        sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+|\n+", c["content"]) if len(s.strip()) > 25]
        snippet = max(sentences, key=len)[:100] if sentences else c["content"][:80]
        out.append({"question": q, "chunk_index": c["chunk_index"], "snippet": snippet, "document": doc["name"]})
    return {"document": doc["name"], "questions": out}


class QuickEvalRunRequest(BaseModel):
    questions: list[dict] = Field(..., min_length=1, max_length=20)
    top_k: int = Field(config.TOP_K, ge=1, le=20)
    strategy: Literal["vector", "keyword", "hybrid"] = "vector"
    rerank: bool = False
    dims: int = Field(config.EMBED_DIM, ge=32, le=config.EMBED_DIM)
    mmr: bool = False
    mmr_lambda: float = Field(0.7, ge=0, le=1)
    doc_filter: list[str] | None = None


@app.post("/api/quick-eval/run", tags=["learning"])
def quick_eval_run(req: QuickEvalRunRequest):
    """Score retrieval for the given questions: where does a chunk containing the snippet rank?"""
    t0 = time.perf_counter()
    qvecs = ollama.embed([config.EMBED_QUERY_PREFIX + q["question"] for q in req.questions])
    rows = []
    with db.connect() as conn:
        for q, v in zip(req.questions, qvecs, strict=True):
            hits, _ = retrieval.retrieve(conn, q["question"], v, max(req.top_k, 10), req.strategy, req.rerank, dims=req.dims,
                                         docs=req.doc_filter or None, use_mmr=req.mmr, mmr_lambda=req.mmr_lambda)
            target = {"expected_doc": q["document"], "snippet": q["snippet"]}
            rank = evaluation.first_rank(hits, target)
            rows.append({"question": q["question"], "rank": rank})
    n = len(rows)
    return {
        "n": n,
        "hit1": sum(r["rank"] == 1 for r in rows) / n,
        "hitk": sum(bool(r["rank"]) and r["rank"] <= req.top_k for r in rows) / n,
        "mrr": sum(1 / r["rank"] for r in rows if r["rank"]) / n,
        "top_k": req.top_k,
        "rows": rows,
        "ms": round((time.perf_counter() - t0) * 1000, 1),
    }


# --------------------------------------------------------------------------- #
# Phase 5: evaluation
# --------------------------------------------------------------------------- #
@app.post("/api/ingest/eval", tags=["evaluation"], response_class=StreamingResponse)
def ingest_eval_documents(params: ChunkParams | None = None):
    """Ingest the sample documents plus the larger evaluation set (./data/eval): 8 documents in total."""
    params = params or ChunkParams()
    files = find_files(Path(config.DATA_DIR) / "samples") + find_files(Path(config.DATA_DIR) / "eval")
    if not files:
        raise HTTPException(404, "no documents found in data/samples or data/eval")
    return stream(_ingest_events([(f.name, f) for f in files], params))


class QuestionIn(BaseModel):
    question: str = Field(min_length=3, max_length=500)
    expected_doc: str = Field(min_length=1)
    snippet: str = Field(min_length=2, max_length=300)


@app.get("/api/eval/questions", tags=["evaluation"])
def eval_questions():
    with db.connect() as conn:
        return evaluation.list_questions(conn)


@app.post("/api/eval/questions", tags=["evaluation"])
def add_eval_question(q: QuestionIn):
    """Add your own question. The snippet must literally appear in the expected document."""
    with db.connect() as conn:
        doc = conn.execute("SELECT content FROM documents WHERE name = %s", (q.expected_doc,)).fetchone()
        if not doc:
            raise HTTPException(422, f"no ingested document is named {q.expected_doc!r}")
        if evaluation.norm(q.snippet) not in evaluation.norm(doc["content"]):
            raise HTTPException(422, "the snippet does not appear in that document's text (copy it exactly)")
        return evaluation.add_question(conn, q.question.strip(), q.expected_doc, q.snippet.strip())


@app.delete("/api/eval/questions/{qid}", tags=["evaluation"])
def delete_eval_question(qid: int):
    with db.connect() as conn:
        if not evaluation.delete_question(conn, qid):
            raise HTTPException(404, "question not found")
    return {"deleted": qid}


@app.post("/api/eval/seed", tags=["evaluation"])
def seed_eval_questions():
    """Load the built-in question set (data/eval/questions.json)."""
    try:
        with db.connect() as conn:
            n = evaluation.seed_questions(conn)
            return {"loaded": n, "total": len(evaluation.list_questions(conn))}
    except FileNotFoundError:
        raise HTTPException(404, "data/eval/questions.json not found")


class EvalConfig(BaseModel):
    id: str = Field(min_length=1, max_length=60)
    label: str | None = None
    strategy: Literal["vector", "keyword", "hybrid"] = "vector"
    rerank: bool = False
    chunk_size: int | None = Field(None, ge=50, le=4000, description="null = the index as it is stored now")
    overlap: int | None = Field(None, ge=0)

    @model_validator(mode="after")
    def check(self):
        if (self.chunk_size is None) != (self.overlap is None):
            raise ValueError("give chunk_size and overlap together, or neither")
        if self.chunk_size is not None and self.overlap >= self.chunk_size:
            raise ValueError("overlap must be smaller than chunk_size")
        return self


class EvalRequest(BaseModel):
    configs: list[EvalConfig] = Field(min_length=1, max_length=16)


@app.post("/api/eval/run", tags=["evaluation"], response_class=StreamingResponse)
def run_eval(req: EvalRequest):
    """Run the evaluation questions under each configuration. SSE events: start, index_building, index,
    config (one per configuration, with hit@k, MRR and a row per question), done."""
    return stream(evaluation.run([c.model_dump() for c in req.configs]))
