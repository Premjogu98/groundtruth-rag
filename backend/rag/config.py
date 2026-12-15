"""All tunable settings in one place. Override any of them with env vars or backend/.env."""
import os

from dotenv import load_dotenv

load_dotenv()

DATABASE_URL = os.getenv("DATABASE_URL", "postgresql://rag:rag@localhost:5432/rag")
OLLAMA_URL = os.getenv("OLLAMA_URL", "http://localhost:11434")

# --- Models (both served locally by Ollama) ---
EMBED_MODEL = os.getenv("EMBED_MODEL", "nomic-embed-text")
EMBED_DIM = int(os.getenv("EMBED_DIM", "768"))  # must match the embedding model's output size
LLM_MODEL = os.getenv("LLM_MODEL", "llama3.2:3b")

# nomic-embed-text was trained with task prefixes: documents and queries are
# embedded slightly differently so that a short question lands near the long
# passage that answers it. Other embedding models may not need these: set to "".
EMBED_DOC_PREFIX = os.getenv("EMBED_DOC_PREFIX", "search_document: ")
EMBED_QUERY_PREFIX = os.getenv("EMBED_QUERY_PREFIX", "search_query: ")

# --- Pipeline defaults (all overridable per call / CLI flag) ---
CHUNK_SIZE = 800      # max characters per chunk
CHUNK_OVERLAP = 150   # characters shared between neighbouring chunks
EMBED_BATCH = 32      # chunks sent to the embedding model per request
NUM_CTX = int(os.getenv("NUM_CTX", "8192"))  # the LLM's context window, in tokens (prompt + answer)
ANSWER_RESERVE = 512  # tokens kept free for the answer
# Measured with Ollama 0.40: a prompt that fits in num_ctx is read in full, but one that doesn't is
# silently cut to about half the window (num_ctx 4096 + a 6,000-token prompt -> only ~2,050 tokens read).
# The UI warns when a prompt goes over this limit.
PROMPT_LIMIT = NUM_CTX - ANSWER_RESERVE
TOP_K = 4             # chunks retrieved per question
# Chunks whose cosine similarity is below this never reach the prompt (0 = keep all). Tuned for
# nomic-embed-text: on the 34 evaluation questions 0.55 drops no correct chunk, while off-topic
# questions score about 0.45-0.53. Keep it in step with MIN_SCORE in frontend/src/lib/defaults.ts.
MIN_SCORE = 0.55
TEMPERATURE = 0.2     # low = more factual / deterministic answers

# --- API (Phase 2) ---
DATA_DIR = os.getenv("DATA_DIR", "/data")  # ./data is mounted here in the backend container
CORS_ORIGINS = os.getenv("CORS_ORIGINS", "http://localhost:5173,http://localhost:3000").split(",")
MAX_UPLOAD_MB = int(os.getenv("MAX_UPLOAD_MB", "20"))

# --- Phase 5: retrieval strategies ---
RERANK_MODEL = os.getenv("RERANK_MODEL", "Xenova/ms-marco-MiniLM-L-6-v2")  # small cross-encoder, ~80 MB
MODEL_CACHE = os.getenv("MODEL_CACHE", "/models")
RERANK_CANDIDATES = 20  # how many chunks the reranker re-scores
RRF_K = 60              # Reciprocal Rank Fusion constant (60 is the value from the original paper)
