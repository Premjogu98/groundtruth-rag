"""Minimal client for Ollama's REST API.

We call the HTTP endpoints directly (instead of an SDK) so you can see exactly
what goes over the wire:
  POST /api/embed  -> text in, vectors out
  POST /api/chat   -> messages in, streamed tokens out
"""
import json
from collections.abc import Iterator

import httpx

from . import config

_client = httpx.Client(base_url=config.OLLAMA_URL, timeout=httpx.Timeout(600.0, connect=5.0))


def _check(msg: dict) -> dict:
    if "error" in msg:
        raise RuntimeError(f"Ollama error: {msg['error']}")
    return msg


def _stream(path: str, payload: dict) -> Iterator[dict]:
    """Ollama streams newline-delimited JSON objects."""
    with _client.stream("POST", path, json=payload) as r:
        r.raise_for_status()
        for line in r.iter_lines():
            if line:
                yield _check(json.loads(line))


def list_models() -> list[str]:
    r = _client.get("/api/tags")
    r.raise_for_status()
    return [m["name"] for m in r.json()["models"]]


def loaded_models() -> list[str]:
    """Models currently loaded in (GPU) memory: the first request to a cold model is slow."""
    r = _client.get("/api/ps")
    r.raise_for_status()
    return [m["name"] for m in r.json()["models"]]


def warmup() -> None:
    """Load both models into memory so the first real request is fast."""
    embed(["warmup"])
    r = _client.post("/api/generate", json={"model": config.LLM_MODEL})  # no prompt = just load
    r.raise_for_status()


def pull(model: str) -> Iterator[dict]:
    """Download a model; yields progress messages."""
    yield from _stream("/api/pull", {"model": model})


def embed(texts: list[str]) -> list[list[float]]:
    """Turn each text into a vector of EMBED_DIM floats."""
    r = _client.post("/api/embed", json={"model": config.EMBED_MODEL, "input": texts})
    r.raise_for_status()
    return _check(r.json())["embeddings"]


def chat_stream(messages: list[dict], temperature: float, model: str | None = None,
                max_tokens: int | None = None) -> Iterator[dict]:
    """Yields chunks like {"message": {"content": "tok"}, "done": false}.
    The final chunk has done=true plus token counts and timings."""
    yield from _stream(
        "/api/chat",
        {
            "model": model or config.LLM_MODEL,
            "messages": messages,
            "stream": True,
            "options": {"temperature": temperature, "num_ctx": config.NUM_CTX,
                        **({"num_predict": max_tokens} if max_tokens else {})},
        },
    )
