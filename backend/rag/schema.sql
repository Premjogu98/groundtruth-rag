-- The vector database is just PostgreSQL with the pgvector extension.
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS documents (
    id          SERIAL PRIMARY KEY,
    name        TEXT NOT NULL UNIQUE,   -- re-ingesting a file with the same name replaces it
    source_path TEXT NOT NULL,
    content     TEXT NOT NULL,          -- full text, so the UI can show chunks in context
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS chunks (
    id          SERIAL PRIMARY KEY,
    document_id INT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    chunk_index INT NOT NULL,
    content     TEXT NOT NULL,
    start_char  INT NOT NULL,
    end_char    INT NOT NULL,
    embedding   vector({dim}) NOT NULL  -- {dim} is filled in from config.EMBED_DIM
);

-- HNSW = approximate nearest-neighbour index. Without it Postgres compares the
-- query against every row (exact, fine for small data, slow for millions).
-- vector_cosine_ops makes the `<=>` operator (cosine distance) use the index.
CREATE INDEX IF NOT EXISTS chunks_embedding_hnsw
    ON chunks USING hnsw (embedding vector_cosine_ops);

-- Phase 5 ----------------------------------------------------------------
-- Keyword search: Postgres full-text search over a generated, indexed column.
-- to_tsvector('english', ...) lower-cases, drops stop words and stems words
-- ("batteries" -> "batteri"), so a question and a chunk meet on word roots.
ALTER TABLE chunks ADD COLUMN IF NOT EXISTS content_tsv tsvector
    GENERATED ALWAYS AS (to_tsvector('english', content)) STORED;
CREATE INDEX IF NOT EXISTS chunks_content_tsv ON chunks USING gin (content_tsv);

-- Evaluation questions: "for this question, the answer lives in <doc> and contains <snippet>".
CREATE TABLE IF NOT EXISTS eval_questions (
    id           SERIAL PRIMARY KEY,
    question     TEXT NOT NULL UNIQUE,
    expected_doc TEXT NOT NULL,
    snippet      TEXT NOT NULL,
    builtin      BOOLEAN NOT NULL DEFAULT false
);
