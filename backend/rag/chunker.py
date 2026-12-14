"""Step 2 of ingestion: split text into overlapping chunks.

Why chunk at all?
  * Embedding models have an input limit, and one vector for a whole book is too blurry.
  * Small, focused chunks give sharper vectors -> better search hits.
  * Only the best few chunks fit into the LLM prompt.

Why overlap?
  A fact that straddles a chunk boundary would otherwise be cut in half.
  Overlap repeats the tail of chunk N at the start of chunk N+1.

Strategy: a sliding window of `size` characters that tries to end on a natural
boundary (paragraph > line > sentence > word) instead of mid-word.
We keep each chunk's start/end offsets so a UI can highlight it in the source.
"""
from dataclasses import asdict, dataclass

SEPARATORS = ["\n\n", "\n", ". ", " "]


@dataclass
class Chunk:
    index: int
    text: str
    start: int  # offset into the original text
    end: int

    def to_dict(self) -> dict:
        return asdict(self)


def chunk_text(text: str, size: int, overlap: int) -> list[Chunk]:
    if size <= 0 or overlap < 0 or overlap >= size:
        raise ValueError("need size > 0 and 0 <= overlap < size")

    chunks: list[Chunk] = []
    n = len(text)
    start = 0
    while start < n:
        end = min(start + size, n)
        if end < n:
            end = _find_break(text, start, end)

        piece = text[start:end]
        stripped = piece.strip()
        if stripped:
            s = start + (len(piece) - len(piece.lstrip()))
            chunks.append(Chunk(len(chunks), stripped, s, s + len(stripped)))

        if end >= n:
            break
        next_start = _snap_to_word(text, end - overlap, end)
        start = next_start if next_start > start else end  # always move forward
    return chunks


def _find_break(text: str, start: int, end: int) -> int:
    """Best boundary in the second half of the window, preferring bigger separators."""
    min_end = start + (end - start) // 2
    for sep in SEPARATORS:
        idx = text.rfind(sep, min_end, end)
        if idx != -1:
            return idx + len(sep)
    return end


def _snap_to_word(text: str, pos: int, limit: int) -> int:
    """Move pos forward so the overlap doesn't start mid-word."""
    if pos <= 0:
        return 0
    while pos < limit and not text[pos - 1].isspace():
        pos += 1
    return pos
