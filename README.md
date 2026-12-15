# groundtruth-rag

[![CI](https://github.com/Premjogu98/groundtruth-rag/actions/workflows/ci.yml/badge.svg)](https://github.com/Premjogu98/groundtruth-rag/actions/workflows/ci.yml)

Retrieval-Augmented Generation you can watch happen. Upload a document, ask a question, and see every step of the
pipeline in 3D with its real data. Everything runs on your machine: no paid APIs and no RAG framework.

![A document is chunked, embedded and stored; a question is embedded, searched, put in a prompt and answered with a citation](docs/images/walkthrough.gif)

## Features

- **3D simulation:** 11 steps from upload to cited answer, driven by the real backend. Nothing is mocked.
- **Hybrid search:** vector search and BM25 merged with Reciprocal Rank Fusion, plus an optional cross-encoder reranker.
- **Guided lessons:** six real retrieval problems to solve by changing the settings.
- **Failure lab:** six ways RAG breaks, such as prompt injection and context overflow, each with a one-click fix.
- **Evaluation:** hit@k, MRR and latency for any mix of strategy, reranking and chunk size.
- **Developer controls:** HyDE, query rewriting, MMR, A/B runs, a grounding check, and the Python behind each step.

<table>
<tr>
<td width="50%"><img src="docs/images/search.png" alt="Step 8: hybrid search in the 3D vector database"><br><sub><b>Search:</b> the question lands among the stored chunks. Gold lines go to the chunks it will use.</sub></td>
<td width="50%"><img src="docs/images/answer.png" alt="Step 11: the answer with its citation"><br><sub><b>Answer:</b> the reply cites the chunk it came from.</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/images/lesson.png" alt="Lesson 3 of 6: find a chunk size that gets the right chunk into the prompt"><br><sub><b>Guided lessons:</b> solve a real problem, then answer one question about why it worked.</sub></td>
<td width="50%"><img src="docs/images/failure-lab.png" alt="The failure lab with six scenarios"><br><sub><b>Failure lab:</b> break the pipeline on purpose, then fix it.</sub></td>
</tr>
</table>

## Quick start

You need Docker with Compose, about 2.3 GB for the models, and an NVIDIA GPU. Without a GPU, delete the `deploy` block
under `ollama` in `docker-compose.yml`; it runs on the CPU, only slower.

```bash
git clone https://github.com/Premjogu98/groundtruth-rag.git
cd groundtruth-rag
docker compose up -d --build
docker compose exec backend python cli.py setup   # first time only: downloads the models
```

Open **http://localhost:5173**, click a sample document and press **Next →**.

## How it works

```mermaid
flowchart TB
    subgraph Indexing
        direction LR
        A[Document] --> B[Parse] --> C[Chunk] --> D[Embed]
    end
    subgraph Answering
        direction LR
        F[Question] --> G[Embed] --> H["Search<br>vector + BM25"] --> I[Build prompt] --> J[LLM] --> K[Cited answer]
    end
    Indexing -- store --> E[("PostgreSQL + pgvector")] -- search --> Answering
```

The pipeline is a Python generator that yields one event per step. The API streams those events to the browser as
Server-Sent Events and the CLI prints the same ones, so the UI always shows what the pipeline really did.

| Part | Built with |
|---|---|
| Models | `llama3.2:3b` and `nomic-embed-text`, served by Ollama |
| Database | PostgreSQL 17 with pgvector (HNSW index) |
| Backend | Python, FastAPI, psycopg |
| Reranker | `ms-marco-MiniLM-L-6-v2` through fastembed (ONNX) |
| Frontend | React, TypeScript, Vite, Tailwind, three.js |

## Design decisions

The numbers come from tests on the bundled documents.

| Decision | Why |
|---|---|
| Hybrid search in the Simulation | On a 925 KB document, vector search put the right chunk in the top 4 for 80% of questions and for none of the incident codes. Hybrid found 100%. |
| 800-character chunks with 150 overlap | Vector search ranked the right chunk first for 82% of questions, but only 68% with 200-character chunks. |
| Minimum score of 0.55 | It drops no correct chunk on the 34 evaluation questions, and stops off-topic text from reaching the model. |
| Reranking is optional | It raised first-place hits from 88% to 100% with hybrid search, but adds about 250 ms per question. |
| No RAG framework | Chunking, BM25, rank fusion, MMR and the prompts are plain Python you can read in `backend/rag/`. |

The evaluation questions reuse words from their documents, which favours keyword search. Results on your documents will differ.

## The app

**Beginner** mode shows the Simulation and Ask. **Advanced** mode adds the other tabs, and a Developer panel on every step.

| Tab | What it is for |
|---|---|
| **Simulation** | The 3D walkthrough, the lessons and the failure lab |
| **Ask** | One question with its retrieved chunks, exact prompt and streamed answer |
| **Compare** | The same question with and without RAG, side by side |
| **Playground** | Change retrieval and chunking settings and see the effect live |
| **Map** | Every chunk as a point in 2D, with your question among them |
| **Evaluate** | Retrieval quality across strategies and chunk sizes |
| **Ingest** | Each ingestion step for the files you add |

## Command line

```bash
docker compose exec backend python cli.py ingest /data/samples
docker compose exec backend python cli.py ask "What does error E-17 mean?" --strategy hybrid
docker compose exec backend python cli.py ask "How many PTO days after 6 years?" --compare   # with and without RAG

# measure retrieval quality on the evaluation documents
docker compose exec backend python cli.py ingest /data/eval
docker compose exec backend python cli.py eval --chunk-sizes 400 200
```

Files you put in `./data` appear in the container under `/data`. Add `--help` to any command for its options.

## API

The interactive documentation is at **http://localhost:8000/docs**. The two main endpoints stream one event per step:

| Endpoint | Events |
|---|---|
| `POST /api/ingest` | `file` → `parse` → `chunk` → `embed_progress` → `embed` → `store` → `done` |
| `POST /api/ask` | `embed_query` → `retrieve` → `prompt` → `token` → `generate` → `done` |

```bash
curl -N localhost:8000/api/ask -H 'Content-Type: application/json' \
     -d '{"question": "What does error E-17 mean?", "strategy": "hybrid"}'
```

## Project structure

```
backend/
  rag/           the pipeline: parser, chunker, retrieval, rerank, prompt, evaluation
  server.py      HTTP API
  cli.py         command line
frontend/src/
  sim/           the 3D simulation, lessons and failure lab
  components/    the other tabs
data/            sample documents (all fictional) and evaluation questions
tests/
  e2e/           browser tests (Playwright)
  bigdoc/        large-document benchmark
```

Code is mounted into the containers, so edits reload without a rebuild. Settings are in `backend/rag/config.py`.

## Tests

CI runs the backend unit tests and the frontend typecheck and build on every push. The other tests need the running app:

```bash
docker compose exec backend python test_units.py    # ranking, metrics and grounding; no models needed
docker compose exec backend python smoke_test.py    # every pipeline step through the API

# browser tests: sim_test, ui_test, dev_controls_test, learning_test, lessons_test
docker build -t groundtruth-e2e tests/e2e
docker run --rm --network host -v "$PWD/tests/e2e:/e2e" -v "$PWD/tests/e2e/screenshots:/out" \
  groundtruth-e2e python /e2e/sim_test.py
```

`tests/bigdoc/make_doc.py` generates a manual of any size with a known answer key, and `run_test.py` scores ingestion,
retrieval and answers against it. Reports are in [`tests/bigdoc`](tests/bigdoc).
