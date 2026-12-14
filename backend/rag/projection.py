"""Squash 768-dimensional embeddings down to 2D (or 3D) so we can draw them.

Method: PCA. Find the two directions along which the chunk vectors vary the most
and use them as the x and y axes. It is a lossy squash: points that look close in
2D are *probably* close in 768D, but not guaranteed. The `explained` values tell
you how much of the total variation the two axes keep.

Vectors are L2-normalised first because search uses cosine similarity, which only
cares about direction.
"""
import numpy as np


def _unit(v: np.ndarray) -> np.ndarray:
    n = np.linalg.norm(v, axis=-1, keepdims=True)
    return v / np.where(n == 0, 1, n)


def project(chunk_vecs: list[np.ndarray], query_vec: list[float] | None = None, dims: int = 2) -> dict:
    """Returns {"points": [[x, y], ...], "query": [x, y] | None, "explained": [e1, e2]} (3 values each with dims=3)."""
    if not chunk_vecs:
        return {"points": [], "query": None, "explained": [0.0] * dims}

    X = _unit(np.vstack(chunk_vecs).astype(np.float64))
    mean = X.mean(axis=0)
    Xc = X - mean

    # SVD of the centred data: rows of Vt are the principal directions.
    _, S, Vt = np.linalg.svd(Xc, full_matrices=False)
    comps = np.zeros((dims, X.shape[1]))
    k = min(dims, Vt.shape[0])
    comps[:k] = Vt[:k]

    var = S**2
    total = var.sum()
    explained = [float(var[i] / total) if total > 0 and i < len(var) else 0.0 for i in range(dims)]

    query = None
    if query_vec is not None:
        q = _unit(np.asarray(query_vec, dtype=np.float64))
        query = ((q - mean) @ comps.T).tolist()

    return {"points": (Xc @ comps.T).tolist(), "query": query, "explained": explained}
