"""Step 2 of ingestion: split text into overlapping chunks.

Why chunk at all?
  * Embedding models have an input limit, and one vector for a whole book is too blurry.
  * Small, focused chunks give sharper vectors -> better search hits.
  * Only the best few chunks fit into the LLM prompt.

Why overlap?
  A fact that straddles a chunk boundary would otherwise be cut in half.
  Overlap repeats the tail of chunk N at the start of chunk N+1.

Modes:
  smart     a sliding window of `size` characters that tries to end on a natural
            boundary (paragraph > line > sentence > word) instead of mid-word. Default.
  fixed     cut every `size` characters exactly, wherever that lands (even mid-word).
            Simple, and a good way to *see* why boundaries matter.
  sentence  split into sentences, then pack whole sentences into chunks of up to `size`
            characters; overlap repeats the last sentence(s) that fit in `overlap`.
We keep each chunk's start/end offsets so a UI can highlight it in the source.
"""
import re
from dataclasses import asdict, dataclass

MODES = ("smart", "fixed", "sentence")
SEPARATORS = ["\n\n", "\n", ". ", " "]


@dataclass
class Chunk:
    index: int
    text: str
    start: int  # offset into the original text
    end: int

    def to_dict(self) -> dict:
        return asdict(self)


def chunk_text(text: str, size: int, overlap: int, mode: str = "smart") -> list[Chunk]:
    if size <= 0 or overlap < 0 or overlap >= size:
        raise ValueError("need size > 0 and 0 <= overlap < size")
    if mode == "fixed":
        return _fixed(text, size, overlap)
    if mode == "sentence":
        return _sentences(text, size, overlap)
    if mode != "smart":
        raise ValueError(f"unknown chunking mode {mode!r}, use one of {', '.join(MODES)}")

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


def _add(chunks: list[Chunk], text: str, start: int, end: int) -> None:
    """Append text[start:end] trimmed of surrounding whitespace, keeping exact offsets."""
    piece = text[start:end]
    stripped = piece.strip()
    if stripped:
        s = start + (len(piece) - len(piece.lstrip()))
        chunks.append(Chunk(len(chunks), stripped, s, s + len(stripped)))


def _fixed(text: str, size: int, overlap: int) -> list[Chunk]:
    chunks: list[Chunk] = []
    step = size - overlap
    for start in range(0, len(text), step):
        _add(chunks, text, start, min(start + size, len(text)))
        if start + size >= len(text):
            break
    return chunks


_SENT_END = re.compile(r"(?<=[.!?])\s+|\n\s*\n|\n(?=\s*(?:[-*#]|\d+\.)\s)")


def _sentences(text: str, size: int, overlap: int) -> list[Chunk]:
    # sentence spans (start, end) in the original text
    spans, pos = [], 0
    for m in _SENT_END.finditer(text):
        if m.start() > pos:
            spans.append((pos, m.start()))
        pos = m.end()
    if pos < len(text):
        spans.append((pos, len(text)))
    # a "sentence" longer than the chunk size is cut with the smart splitter
    flat = []
    for s, e in spans:
        if e - s <= size:
            flat.append((s, e))
        else:
            flat += [(s + c.start, s + c.end) for c in chunk_text(text[s:e], size, 0, "smart")]

    chunks: list[Chunk] = []
    i = 0
    while i < len(flat):
        j = i
        while j + 1 < len(flat) and flat[j + 1][1] - flat[i][0] <= size:
            j += 1
        _add(chunks, text, flat[i][0], flat[j][1])
        if j + 1 >= len(flat):
            break
        # overlap: step back over whole sentences that fit in `overlap` characters
        k = j + 1
        while k - 1 > i and flat[j][1] - flat[k - 1][0] <= overlap:
            k -= 1
        i = k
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
