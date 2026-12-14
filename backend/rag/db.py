"""Everything that touches PostgreSQL + pgvector."""
from pathlib import Path

import numpy as np
import psycopg
from pgvector.psycopg import register_vector
from psycopg.rows import dict_row

from . import config
from .chunker import Chunk

SCHEMA = Path(__file__).with_name("schema.sql")


def connect() -> psycopg.Connection:
    conn = psycopg.connect(config.DATABASE_URL, autocommit=True, row_factory=dict_row)
    conn.execute("CREATE EXTENSION IF NOT EXISTS vector")
    register_vector(conn)  # lets us pass numpy arrays as `vector` values
    return conn


def init_schema(conn: psycopg.Connection) -> None:
    conn.execute(SCHEMA.read_text().replace("{dim}", str(config.EMBED_DIM)))


def save_document(
    conn: psycopg.Connection,
    name: str,
    source_path: str,
    content: str,
    chunks: list[Chunk],
    embeddings: list[list[float]],
) -> int:
    """Replace any previous document with the same name, then insert it and its chunks atomically."""
    with conn.transaction():
        conn.execute("DELETE FROM documents WHERE name = %s", (name,))
        doc_id = conn.execute(
            "INSERT INTO documents (name, source_path, content) VALUES (%s, %s, %s) RETURNING id",
            (name, source_path, content),
        ).fetchone()["id"]
        with conn.cursor() as cur:
            cur.executemany(
                """INSERT INTO chunks (document_id, chunk_index, content, start_char, end_char, embedding)
                   VALUES (%s, %s, %s, %s, %s, %s)""",
                [
                    (doc_id, c.index, c.text, c.start, c.end, np.array(e, dtype=np.float32))
                    for c, e in zip(chunks, embeddings, strict=True)
                ],
            )
    return doc_id


def _vec_expr(dims: int | None) -> str:
    """SQL for the stored vector, cut to its first `dims` numbers and re-normalised.

    nomic-embed-text is a Matryoshka model: its leading dimensions carry most of the
    meaning, so a shorter prefix is a smaller, faster, slightly less precise embedding.
    The full 768 dims use the HNSW index; a shorter prefix is compared by a full scan."""
    if not dims or dims >= config.EMBED_DIM:
        return "c.embedding"
    return f"l2_normalize(subvector(c.embedding, 1, {int(dims)}))"


def truncate(vec: list[float], dims: int | None) -> list[float]:
    if not dims or dims >= len(vec):
        return vec
    v = np.array(vec[:dims], dtype=np.float32)
    return (v / (np.linalg.norm(v) or 1.0)).tolist()


def search(conn: psycopg.Connection, query_vec: list[float], k: int, dims: int | None = None,
           docs: list[str] | None = None) -> list[dict]:
    """Nearest-neighbour search.

    `<=>` is pgvector's cosine DISTANCE (0 = same direction, 2 = opposite).
    We report similarity = 1 - distance, so higher = more relevant.
    """
    q = np.array(truncate(query_vec, dims), dtype=np.float32)
    e = _vec_expr(dims)
    return conn.execute(
        f"""SELECT c.id, d.name AS document, c.chunk_index, c.content,
                  c.start_char, c.end_char,
                  1 - ({e} <=> %s) AS score
             FROM chunks c JOIN documents d ON d.id = c.document_id
            {"WHERE d.name = ANY(%s)" if docs else ""}
            ORDER BY {e} <=> %s
            LIMIT %s""",
        (q, docs, q, k) if docs else (q, q, k),
    ).fetchall()


def keyword_postings(conn: psycopg.Connection, tokens: list[str]) -> dict:
    """Everything BM25 needs, in one pass over the chunks that contain a query word.

    Returns {"lexemes", "n", "avgdl", "postings"} where `postings` has one row per
    (chunk, query word): the chunk id, its length, the word's stem and how many times
    it occurs in the chunk (tf). Document frequency (df) is the number of chunks that
    appear for a stem.
    """
    empty = {"lexemes": [], "n": 0, "avgdl": 0.0, "postings": []}
    if not tokens:
        return empty
    # the question's stems, produced by Postgres' own analyzer so they match what is indexed
    lexemes = [r["lexeme"] for r in conn.execute(
        "SELECT lexeme FROM unnest(to_tsvector('english', %s))", (" ".join(tokens),)).fetchall()]
    if not lexemes:  # the question was only stop words
        return empty
    stats = conn.execute("SELECT count(*) AS n, coalesce(avg(length(content)), 0) AS avgdl FROM chunks").fetchone()
    # the GIN index narrows the scan to chunks containing at least one query word
    prefilter = " || ".join(["plainto_tsquery('english', %s)"] * len(tokens))
    postings = conn.execute(
        f"""SELECT c.id, length(c.content) AS dl, u.lexeme, cardinality(u.positions) AS tf
              FROM chunks c, LATERAL unnest(c.content_tsv) AS u(lexeme, positions, weights)
             WHERE c.content_tsv @@ ({prefilter}) AND u.lexeme = ANY(%s)""",
        (*tokens, lexemes),
    ).fetchall()
    return {"lexemes": lexemes, "n": stats["n"], "avgdl": float(stats["avgdl"]), "postings": postings}


def chunks_by_ids(conn: psycopg.Connection, ids: list[int], query_vec: list[float], dims: int | None = None) -> list[dict]:
    """Full chunk rows (with cosine similarity to the question) for the given ids."""
    if not ids:
        return []
    q = np.array(truncate(query_vec, dims), dtype=np.float32)
    return conn.execute(
        f"""SELECT c.id, d.name AS document, c.chunk_index, c.content, c.start_char, c.end_char,
                  1 - ({_vec_expr(dims)} <=> %s) AS score
             FROM chunks c JOIN documents d ON d.id = c.document_id
            WHERE c.id = ANY(%s)""",
        (q, ids),
    ).fetchall()


def vectors_by_ids(conn: psycopg.Connection, ids: list[int], dims: int | None = None) -> dict[int, np.ndarray]:
    """Unit-length embeddings (cut to `dims`) for the given chunk ids: what MMR compares."""
    if not ids:
        return {}
    rows = conn.execute("SELECT id, embedding FROM chunks WHERE id = ANY(%s)", (ids,)).fetchall()
    vec = lambda e: e.to_list() if hasattr(e, "to_list") else list(e)  # pgvector's Vector type or a plain array
    return {r["id"]: np.array(truncate(vec(r["embedding"]), dims), dtype=np.float32) for r in rows}


def all_chunk_vectors(conn: psycopg.Connection) -> list[dict]:
    """Every chunk with its embedding (numpy array): input for the 2D map."""
    rows = conn.execute(
        """SELECT c.id, c.document_id, d.name AS document, c.chunk_index, c.content, c.embedding
             FROM chunks c JOIN documents d ON d.id = c.document_id
            ORDER BY c.document_id, c.chunk_index"""
    ).fetchall()
    for r in rows:  # depending on the pgvector version this is a Vector object or already numpy
        e = r["embedding"]
        r["embedding"] = e.to_numpy() if hasattr(e, "to_numpy") else np.asarray(e)
    return rows


def list_documents(conn: psycopg.Connection) -> list[dict]:
    return conn.execute(
        """SELECT d.id, d.name, length(d.content) AS chars, count(c.id) AS chunks, d.created_at
             FROM documents d LEFT JOIN chunks c ON c.document_id = d.id
            GROUP BY d.id ORDER BY d.id"""
    ).fetchall()


def get_document(conn: psycopg.Connection, doc_id: int) -> dict | None:
    return conn.execute(
        "SELECT id, name, source_path, content, created_at FROM documents WHERE id = %s", (doc_id,)
    ).fetchone()


def get_chunks(conn: psycopg.Connection, doc_id: int) -> list[dict]:
    """Chunks with their offsets into the document text (embeddings left out: 768 floats each)."""
    return conn.execute(
        """SELECT id, chunk_index, content, start_char, end_char
             FROM chunks WHERE document_id = %s ORDER BY chunk_index""",
        (doc_id,),
    ).fetchall()


def delete_document(conn: psycopg.Connection, doc_id: int) -> bool:
    return conn.execute("DELETE FROM documents WHERE id = %s", (doc_id,)).rowcount > 0


def reset(conn: psycopg.Connection, drop: bool = False) -> None:
    """Delete all data. drop=True also removes the tables (needed after a schema change)."""
    if drop:
        conn.execute("DROP TABLE IF EXISTS chunks, documents CASCADE")
    else:
        conn.execute("TRUNCATE documents, chunks RESTART IDENTITY CASCADE")
