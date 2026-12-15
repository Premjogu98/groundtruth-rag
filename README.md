# groundtruth-rag

[![CI](https://github.com/Premjogu98/groundtruth-rag/actions/workflows/ci.yml/badge.svg)](https://github.com/Premjogu98/groundtruth-rag/actions/workflows/ci.yml)

A fully local Retrieval-Augmented Generation (RAG) pipeline built to show **every step**:
no paid APIs, no black-box frameworks.

![A document is chunked, embedded and stored; a question is embedded, searched, put in a prompt and answered with a citation](docs/images/walkthrough.gif)

<table>
<tr>
<td width="50%"><img src="docs/images/search.png" alt="Step 8: hybrid search in the 3D vector database"><br><sub><b>Search</b> · the question lands among the stored chunks; gold lines go to the chunks it will use.</sub></td>
<td width="50%"><img src="docs/images/answer.png" alt="Step 11: the answer with its citation"><br><sub><b>Answer</b> · the reply cites the chunk it came from.</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/images/advanced-search.png" alt="Advanced mode: ranking details with cosine, BM25 and RRF scores"><br><sub><b>Advanced mode</b> · every score behind the ranking, explained in plain English.</sub></td>
<td width="50%"><img src="docs/images/failure-lab.png" alt="The failure-mode lab with six scenarios"><br><sub><b>Failure lab</b> · six ways RAG breaks, each with a one-click fix.</sub></td>
</tr>
<tr>
<td colspan="2"><img src="docs/images/lesson.png" alt="Lesson 3 of 6: find a chunk size that gets the right chunk into the prompt"><br><sub><b>Guided lessons</b> · six real problems to solve with the controls, each followed by one question.</sub></td>
</tr>
</table>

| Piece | What | Where |
|---|---|---|
| LLM | `llama3.2:3b` via Ollama | Docker, GPU |
| Embeddings | `nomic-embed-text` (768-dim) via Ollama | Docker, GPU |
| Vector DB | PostgreSQL 17 + pgvector (HNSW index) | Docker |
| Search | vector (pgvector) · keyword (BM25 on Postgres full-text) · hybrid (RRF) · cross-encoder reranker (fastembed/ONNX) | `backend/rag/retrieval.py` |
| UI | React + Vite + Tailwind, **http://localhost:5173** | `frontend/` (runs in the `frontend` container) |
| API | FastAPI + Server-Sent Events, http://localhost:8000 | `backend/server.py` |
| CLI | Python: httpx, psycopg, rich | `backend/cli.py` |

All code runs in Docker. `./backend` is bind-mounted at `/app` and `./data` at `/data`,
so edits on the host take effect immediately, with no rebuild needed.
Rebuild only when `requirements.txt` changes: `docker compose up -d --build backend`.

## Quick start

```bash
docker compose up -d --build               # postgres + ollama + backend + frontend
```

Then open **http://localhost:5173**. The **Simulation** tab walks you through the whole pipeline in 3D: pick a sample or upload a file, press **Next →** through each step, then ask a question.
For the hands-on tools, click **Load samples** in the sidebar of any other tab, then ask a question.
(First time only: `docker compose exec backend python cli.py setup` downloads the models, about 2.3 GB.)

The CLI also works, from a shell inside the backend container:

```bash

# open a shell inside the backend container
docker compose exec backend bash

# ...then, inside the container (/app):
python cli.py setup                        # one-time: pull models (~2.3 GB), create tables
python cli.py ingest /data/samples         # parse → chunk → embed → store
python cli.py ask "What does error E-17 mean?"
exit
```

Or run a one-off command without opening a shell:

```bash
docker compose exec backend python cli.py ask "How many PTO days after 6 years?" --compare
```

## Commands (inside the backend container)

```bash
python cli.py ingest <file|folder> [--chunk-size 800] [--overlap 150] [-v]
python cli.py ask "<question>" [-k 4] [-t 0.2] [--min-score 0.55] [--strategy vector|keyword|hybrid] [--rerank] [--show-prompt] [--no-rag] [--compare]
python cli.py eval [--chunk-sizes 400 200]   # retrieval quality table (needs the evaluation documents, see below)
python cli.py docs           # list ingested documents
python cli.py reset          # delete everything
python cli.py reset --drop   # also drop + recreate tables (after editing schema.sql)
```

Put your own documents in `./data/`, and they appear in the container at `/data/`.

## The UI (Phase 3)

| Tab | What you see |
|---|---|
| **Simulation** | The landing page: an 11-step 3D walkthrough driven by the real backend. See [The Simulation](#the-simulation) below. |
| **Ask** | The 4 query steps appear live as the backend finishes them: the question vector, the retrieved chunks with similarity bars, the exact prompt sent to the LLM, and the answer streaming token by token. `[n]` citations are chips: hover to highlight the chunk, click to open it in its document. |
| **Evaluate** | Measure retrieval with numbers: load the 8-document / 34-question evaluation set (or add your own questions), pick retrieval setups and chunk sizes, and get hit@1/3/5, MRR and latency per setup, plus a question-by-configuration matrix showing exactly which questions fail where. |
| **Compare** | One question, two columns streaming side by side: the bare LLM vs the LLM with your documents. The quickest way to see what RAG changes. |
| **Playground** | *Retrieval:* drag top-k and min-score and the retrieved chunks update live (no LLM, ~20 ms). Pin a baseline to see which chunks enter or leave the prompt, then run the model and compare with the previous answer. *Chunking:* preview another chunk size on a stored document, then apply it to re-embed. |
| **Map** | Every chunk as a dot in 2D (PCA of the 768-dim vectors), coloured by document. Type a question and a star lands among them, with lines to the retrieved chunks. |
| **Ingest** | parse → chunk → embed → store for each file, with a chunk map, an embedding progress bar and a vector preview. |
| **Document** | The source text with every chunk colour-highlighted; overlaps are striped. Click a chunk for its offsets and overlap. |

**Min score** (similarity threshold): chunks scoring below it are shown greyed out as *dropped* and never reach the prompt. With these documents, relevant
chunks score about 0.55–0.70 and off-topic ones about 0.45–0.49, so every tab, the API and the CLI start at 0.55
(on the 34 evaluation questions that drops no correct chunk). Set it to 0 to keep everything.
If nothing clears the bar, the prompt says no context was found and the model should say "I don't know".

Things to try: ask "What is the capital of France?" with min score 0 and then 0.55; open **Compare** and ask a question about the PTO policy;
in **Playground** raise min score until chunks leave the prompt; re-chunk a document at 300 and ask again; toggle **RAG off** and ask the same question; drag **top-k** to 1 or 10; re-ingest with a chunk size of 300 and look at the
chunk map; open **Raw SSE events** to see exactly what the backend sent.

Frontend commands (it hot-reloads on save, no rebuild needed):

```bash
docker compose exec frontend npm run typecheck     # TypeScript check
docker compose logs -f frontend                    # Vite logs
docker compose up -d --build frontend              # rebuild after changing package.json
```

**Browser test** (real Chromium drives the whole UI: ingest, ask, citations, RAG off, stop, upload, delete):

```bash
docker build -t groundtruth-e2e tests/e2e
docker run --rm --network host -v "$PWD/tests/e2e:/e2e" -v "$PWD/tests/e2e/screenshots:/out" groundtruth-e2e python /e2e/ui_test.py
```

It needs the sample documents loaded and leaves your data as it found it.

## The Simulation

The first tab explains RAG to someone who has never heard of it. It is a 3D scene (three.js through react-three-fiber)
where a document travels past five machines and a question travels back. Every number on screen comes from the real backend: nothing is mocked.

| Phase | Step | What moves in 3D | What the inspector shows (real data) |
|---|---|---|---|
| **1 · Prepare the document (once)** | 1 Upload | paper lands on the desk | file, characters, live progress of each ingest event |
| | 2 Read | paper is scanned by the parser | the parsed text |
| | 3 Chunk | paper is cut into chunk cards | every chunk, with chunk size and overlap |
| | 4 Embed | cards pass the embedding model and grow bars (their real first 12 numbers) | model, 768 dimensions, vector values |
| | 5 Store | cards fly into the vector-database cube as points (PCA of the real vectors to 3D); other documents' chunks are grey | vectors stored, other documents |
| **2 · Answer a question (every time)** | 6 Ask | a question bubble on the phone | your question, or a suggested one |
| | 7 Embed Q | the bubble passes the same embedding model | the exact text embedded (`search_query:` prefix), its vector |
| | 8 Search | the question lands in the cube; gold beams to kept chunks, grey to dropped ones | top-4 hits, cosine scores, which cleared the 0.55 cut-off |
| | 9 Augment | kept chunks fly onto the prompt board | the exact system + user messages sent to the LLM |
| | 10 Generate | the LLM glows while it writes | the answer streaming token by token, tokens/s |
| | 11 Answer | the answer appears on the phone | answer with citation chips and the chunks they point to |

- **How it is driven:** one `POST /api/ingest` (SSE) for the document, `POST /api/map {dims: 3}` for the 3D positions, and one `POST /api/ask` (SSE) per question.
  The events arrive in about a second; the steps let you replay them at your own pace (or tick **Auto-play**).
- **Documents to try:** `data/demo/aurora-cloud-employee-handbook.md` (a 21-section fictional handbook) and the two samples.
  The demo folder is separate from `data/samples` so it doesn't change the evaluation set. Uploads accept .txt, .md and .pdf.
- **Try** an off-topic question such as "What is the capital of France?": no chunk clears the cut-off, the prompt has no context, and the model says it doesn't know.
- **Source:** `frontend/src/sim/`: `SimView.tsx` (steps and inspector), `world3d.tsx` (the 3D scene), `useSimulation.ts` (streams the real pipelines),
  `DevPanel.tsx` and `DevExtras.tsx` (Advanced mode), `lab.ts` (failure scenarios), `lessons.ts` and `LessonPanel.tsx` (guided lessons), `sim.css`.
- **Test:** `tests/e2e/sim_test.py` plays the whole walkthrough in a real browser, including the "I don't know" path:

```bash
docker run --rm --network host -v "$PWD/tests/e2e:/e2e" -v "$PWD/tests/e2e/screenshots:/out" groundtruth-e2e python /e2e/sim_test.py
```

### Guided lessons

**Lessons** (next to the glossary) turns the controls into exercises. Each lesson sets up a real run with a problem, you change
the settings until the goal is met, then one question checks why it worked. Goals look at what retrieval returned, not at the
model's wording, so the same settings always give the same result. Your own settings come back when you leave.

| Lesson | Starting problem | What you learn |
|---|---|---|
| 1 Search by meaning | find the hotel rule without saying hotel, night or limit | embeddings compare meaning, not words |
| 2 When meaning is not enough | vector search misses the code MV-683 | when to use keyword or hybrid search |
| 3 Chunks that are too big | the right 3,000-character chunk scores 0.53 and is dropped | one vector can't describe many topics well |
| 4 Top-k and reranking | the answer is ranked 2nd and only one chunk is used | raising top-k compared with reranking |
| 5 Knowing when to stay silent | "What is the capital of France?" still puts 4 chunks in the prompt | choosing a minimum score |
| 6 Less context, same answer | about 7,300 tokens for a one-sentence answer | sending the smallest context that works |

### Beginner and Advanced mode

A switch in the header picks how deep the Simulation goes. **Beginner** shows the guided walkthrough with sensible defaults.
**Advanced** adds a developer panel to every step:

| Feature | Where | What you learn |
|---|---|---|
| Chunking, dimensions, retrieval, prompt and generation controls | every step | each knob, with **Re-chunk** / **Re-run** so its effect is visible at once |
| **Show me the code** | every step | the real Python behind the step, read live from the running backend |
| **Failure-mode lab** | panel header | six one-click scenarios that break RAG on purpose (vector search missing an exact code, chunks too small, min score too high, no retrieval, prompt injection, context overflow), each with why it fails and a one-click fix |
| Chunk boundaries | 3 Chunk | the document with every chunk, overlap and gap highlighted, and any sentence cut across chunks |
| **Measure retrieval** | 5 Store, 8 Search | the LLM writes test questions from the document; hit@1, hit@k and MRR for the current settings, one row per try |
| Query rewriting and **HyDE** | 6 Ask, 7 Embed Q | search with an LLM-rewritten query or a hypothetical answer, and see the text that was embedded |
| **MMR** and document filter | 6 Ask, 8 Search | trade relevance for variety; search only chosen documents |
| **A/B compare** | 8 Search | the same question with a second set of settings, side by side, with each chunk's rank change |
| Context budget | 9 Augment | how much of the model's window the rules, chunks and question use, and a warning when Ollama silently cuts the prompt |
| Timing breakdown | 10 Generate, 11 Answer | milliseconds per stage, from parsing to the grounding check |
| Grounding check | 11 Answer | each answer sentence marked supported, check this, no citation, or abstained |
| Run history | 11 Answer | the last 25 runs with their settings and results; apply any of them again |

Tests: `tests/e2e/dev_controls_test.py` (every control), `tests/e2e/learning_test.py` (the lab and the learning aids) and
`tests/e2e/lessons_test.py` (solves every lesson).

The images at the top of this README come from the running app. To capture them again:

```bash
docker run --rm --network host -v "$PWD/tests/e2e:/e2e" -v "$PWD/docs/images:/img" groundtruth-e2e \
  sh -c "pip install -q pillow && python /e2e/capture_readme.py"
```

CI (`.github/workflows/ci.yml`) runs the backend unit tests and the frontend typecheck and build on every push.
The browser tests need the full stack (Ollama and a GPU), so they run locally.

## API (Phase 2)

The backend container runs the API at **http://localhost:8000** and reloads on every save.
Interactive docs (try every endpoint in the browser): **http://localhost:8000/docs**

| Method | Path | What |
|---|---|---|
| GET | `/api/health` | DB, Ollama and models ready? |
| GET | `/api/config` | models + default parameters |
| GET | `/api/documents` | list documents |
| GET | `/api/documents/{id}` | full text + chunks with offsets |
| DELETE | `/api/documents/{id}` | delete one document |
| POST | `/api/reset` | delete everything |
| POST | `/api/ingest` | **SSE**: upload files (multipart: `files`, `chunk_size`, `overlap`) |
| GET | `/api/samples` | file names of the bundled documents (`./data/demo` + `./data/samples`) |
| POST | `/api/ingest/samples` | **SSE**: ingest `./data/samples`, or one bundled file with `?name=<file>` |
| POST | `/api/ask` | **SSE**: JSON `{question, top_k, use_rag, temperature, threshold, strategy, rerank}`, plus optional `dims`, `system_prompt`, `model`, `max_tokens`, `query_mode` (`none`/`rewrite`/`hyde`), `mmr`, `mmr_lambda`, `doc_filter`, `check_grounding` |
| POST | `/api/retrieve` | retrieval only (no LLM): `{question, top_k, threshold, strategy, rerank}` → hits with `kept` flags, rank details and timings |
| POST | `/api/ingest/eval` | **SSE**: ingest the 2 samples + the 6 evaluation documents (`./data/eval`) |
| GET / POST / DELETE | `/api/eval/questions[/{id}]` | list / add / delete evaluation questions (a snippet must appear in its document) |
| POST | `/api/eval/seed` | load the built-in 34 questions |
| POST | `/api/eval/run` | **SSE**: evaluate configurations `{id, strategy, rerank, chunk_size?, overlap?}` → `config` events with hit@k, MRR, per-question ranks |
| POST | `/api/map` | PCA position of every chunk, and of the question if given: 2D by default, 3D with `{"dims": 3}` |
| POST | `/api/chunk-preview` | how a stored document *would* chunk with other settings (nothing stored) |
| POST | `/api/documents/{id}/rechunk` | **SSE**: re-chunk and re-embed a stored document |
| GET | `/api/models` | chat models installed in Ollama |
| GET | `/api/code` | the source of the functions behind each Simulation step |
| POST | `/api/quick-eval/questions` | LLM-written test questions for one document `{doc_id, n}` |
| POST | `/api/quick-eval/run` | hit@1, hit@k and MRR for those questions with given retrieval settings |

Streaming endpoints send one SSE event per pipeline step. This is the same data the CLI prints:

```
event: retrieve
data: {"step": "retrieve", "ms": 2.6, "data": {"top_k": 2, "hits": [...]}}
```

| Endpoint | Event order |
|---|---|
| `/api/ask` | (`transform` with rewrite/HyDE) → `embed_query` → `retrieve` (every hit has `kept: true/false`) → `prompt` → `token` × N → `generate` → (`grounding`) → `done` |
| `/api/ask` with `use_rag: false` | `prompt` → `token` × N → `generate` → `done` |
| `/api/ingest` | per file: `file` → `parse` → `chunk` → `embed_progress` × N → `embed` → `store`; then `done` |
| any | `error` if something fails (a bad file in a batch doesn't stop the others) |

Watch a stream live from your terminal (`-N` turns off curl's buffering):

```bash
curl -N -X POST localhost:8000/api/ask -H 'Content-Type: application/json' \
     -d '{"question": "What does error E-17 mean?", "top_k": 2}'

curl -N -X POST localhost:8000/api/ingest -F files=@data/samples/kestrel-7-sensor-manual.md -F chunk_size=300 -F overlap=50
```

If the client disconnects mid-answer, the server closes the request to Ollama, so the GPU stops generating.

## Search strategies and evaluation (Phase 5)

**Four ways to retrieve**, selectable in Ask, Compare and Playground (and `--strategy` / `--rerank` on the CLI):

| | How it ranks | Strong at | Weak at |
|---|---|---|---|
| **Vector** | cosine similarity of embeddings | paraphrases, meaning | exact codes and names |
| **Keyword** | BM25: words shared with the question, rare words count more | "E-17", "CVE-2026-1187" | synonyms |
| **Hybrid** | both rankings merged with Reciprocal Rank Fusion (1/(60+rank) from each list) | a bit of both | can be dragged down by the weaker search |
| **+ Rerank** | a cross-encoder reads the question and each of the best 20 candidates together | accurate ordering | ~100–250 ms extra |

Every hit shows why it ranked where it did: `vec #2`, `kw #1`, `rrf 0.0328`, `rerank 5.6 ↑#3`.

**Evaluating.** Open the **Evaluate** tab → *Load evaluation documents & questions* → *Run*. Each question names the document and the exact
text that answers it; a retrieval counts as a hit if a returned chunk from that document contains the text. No LLM is involved, so runs are
fast and repeatable. Chunk sizes other than the stored one are tested on a temporary copy in a throwaway Postgres schema, so your documents
are never touched. From the terminal:

```bash
docker compose exec backend sh -c "python cli.py ingest /data/samples && python cli.py ingest /data/eval"   # or use the Evaluate tab
docker compose exec backend python cli.py eval --chunk-sizes 400 200
```

What it showed on the bundled data (stored 800/150 chunks, 34 questions): plain vector search ranks the answer first for 82% of questions, keyword for 94%,
hybrid for 88%, and reranking brings both vector and hybrid to 100%, at about 250 ms more per question. Smaller chunks (200 characters) were *worse* for every strategy.
Your numbers will differ with your documents: that is the point of measuring.

Caveat: the questions reuse the documents' own words, which favours keyword search; real users paraphrase more. Add your own questions in the tab.

**Unit tests** (BM25, RRF, metrics, projection; no database or models needed):

```bash
docker compose exec backend python test_units.py
```

The reranker model (`Xenova/ms-marco-MiniLM-L-6-v2`, ~80 MB) downloads on first use into the `models` volume. Set `RERANK_MODEL` to use a bigger one
such as `BAAI/bge-reranker-base` (~1 GB, slower, more accurate).

**Smoke test** (uploads a temporary doc, checks every endpoint and event, then cleans up):

```bash
docker compose exec backend python smoke_test.py
```

## Editor autocomplete (optional)

Code is never run locally, but VS Code needs the packages installed to resolve imports:

```bash
workon groundtruth-rag   # virtualenvwrapper env, already created
```
In VS Code, open **Python: Select Interpreter** and pick `~/.virtualenvs/groundtruth-rag/bin/python`.

## How it works

```
INGEST   file ──parse──▶ text ──chunk──▶ pieces ──embed──▶ vectors ──store──▶ pgvector

QUERY    question ──embed──▶ vector ──search (cosine)──▶ top-k chunks
             └──────────────── augment prompt ◀────────────────┘
                                    │
                               LLM generate ──▶ answer with [citations]
```

| File | Step |
|---|---|
| [backend/rag/parser.py](backend/rag/parser.py) | Parse: .txt / .md / .pdf to clean text |
| [backend/rag/retrieval.py](backend/rag/retrieval.py) | Search: vector, keyword (BM25), hybrid (RRF), optional rerank |
| [backend/rag/rerank.py](backend/rag/rerank.py) | Cross-encoder reranker |
| [backend/rag/evaluation.py](backend/rag/evaluation.py) | Metrics (hit@k, MRR) and throwaway indexes for chunk-size experiments |
| [backend/rag/projection.py](backend/rag/projection.py) | Map: PCA from 768 dimensions to 2 |
| [backend/rag/chunker.py](backend/rag/chunker.py) | Chunk: sliding window with overlap, snapped to natural boundaries |
| [backend/rag/ollama.py](backend/rag/ollama.py) | Embed + generate: raw calls to Ollama's REST API |
| [backend/rag/schema.sql](backend/rag/schema.sql) | The vector database schema |
| [backend/rag/db.py](backend/rag/db.py) | Store + similarity search (`<=>` = cosine distance) |
| [backend/rag/prompt.py](backend/rag/prompt.py) | Augment: how retrieved chunks are pasted into the prompt |
| [backend/rag/pipeline.py](backend/rag/pipeline.py) | Both pipelines, as generators of step events |
| [backend/cli.py](backend/cli.py) | Terminal view of those events |
| [backend/server.py](backend/server.py) | The same events as an HTTP/SSE API |

`pipeline.py` yields an event for every step (`{"step", "ms", "data"}`). The CLI prints
them, and the API streams them to the browser as SSE. The pipeline code is the same for both.

## Experiments to try

1. **RAG vs no RAG:** `ask "How many PTO days after 6 years?" --compare`. Without RAG the model guesses.
2. **See the real prompt:** `--show-prompt`. This is everything the LLM sees.
3. **Chunk size:** `reset`, then `ingest /data/samples --chunk-size 300 --overlap 50`, and ask again.
   Watch how the scores and answers change.
4. **top-k:** `-k 1` vs `-k 8`. Too few chunks can miss the answer; too many add noise.
5. **Out-of-scope question:** `ask "Who is the CEO?"`. The answer should be "I don't know".
6. **Peek into the DB:**
   `docker exec -it groundtruth-postgres psql -U rag -c "SELECT id, chunk_index, left(content,60), embedding::text::varchar(80) FROM chunks LIMIT 5;"`

## Roadmap

- [x] Phase 1: core pipeline + CLI
- [x] Phase 2: FastAPI + SSE step events
- [x] Phase 3: React UI with pipeline view, chunk viewer and prompt inspector
- [x] Phase 4: 2D embedding map, parameter playground, RAG-vs-no-RAG view, similarity threshold
- [x] Phase 5: hybrid search (BM25 + vector), reranker, evaluation set
- [x] Simulation: 3D step-by-step walkthrough for beginners, driven by the real pipeline

## Testing with large documents

`tests/bigdoc/make_doc.py` generates a fictional railway manual with a known answer key, at any size
(`--scale`, `--format md|txt`). `tests/bigdoc/run_test.py` ingests it and checks ingestion, retrieval
(hit@1/4/10, MRR) and the final answers separately. On a 925 KB plain-text file (1,816 chunks),
hybrid search puts the right chunk in the top 4 for every question; vector search alone misses all
incident-code questions. Reports: `tests/bigdoc/report*.md`.
