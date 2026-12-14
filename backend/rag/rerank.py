"""Reranking with a cross-encoder.

Vector search compares two *separately computed* embeddings (the question's and the
chunk's). That is fast, but the model never sees them together. A cross-encoder reads
the question and one chunk side by side and outputs a relevance score. That is more
accurate and much slower, so it is only used to re-order a short list that cheaper
search already found.

fastembed runs the model with ONNX on the CPU: no PyTorch needed, ~80 MB download.
"""
import threading

from . import config

_lock = threading.Lock()
_model = None


def get():
    """Load the model on first use (cached on disk after the first download)."""
    global _model
    with _lock:
        if _model is None:
            from fastembed.rerank.cross_encoder import TextCrossEncoder

            _model = TextCrossEncoder(model_name=config.RERANK_MODEL, cache_dir=config.MODEL_CACHE)
    return _model


def is_loaded() -> bool:
    return _model is not None


def score(query: str, documents: list[str]) -> list[float]:
    """One relevance score per document (raw logits: higher = more relevant, not a probability)."""
    if not documents:
        return []
    return [float(s) for s in get().rerank(query, documents)]
