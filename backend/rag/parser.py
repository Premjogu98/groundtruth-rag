"""Step 1 of ingestion: get plain text out of a file."""
import re
from pathlib import Path

SUPPORTED = {".txt", ".md", ".pdf"}


def load_text(path: Path) -> str:
    if path.suffix.lower() == ".pdf":
        from pypdf import PdfReader

        pages = [page.extract_text() or "" for page in PdfReader(path).pages]
        text = "\n\n".join(pages)
    else:
        text = path.read_text(encoding="utf-8", errors="replace")
    return clean(text)


def clean(text: str) -> str:
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = "\n".join(line.rstrip() for line in text.split("\n"))
    text = re.sub(r"\n{3,}", "\n\n", text)  # collapse big gaps
    return text.strip()


def find_files(target: Path) -> list[Path]:
    if target.is_file():
        return [target]
    return sorted(p for p in target.rglob("*") if p.is_file() and p.suffix.lower() in SUPPORTED)
