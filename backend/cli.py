"""groundtruth-rag CLI: watch every step of a RAG pipeline in your terminal.

    python cli.py setup                     # pull models + create tables
    python cli.py ingest /data/samples      # parse -> chunk -> embed -> store
    python cli.py ask "How many PTO days do I get?"
    python cli.py ask "..." --compare       # same question with and without RAG
    python cli.py ask "..." --show-prompt   # print the exact prompt sent to the LLM
    python cli.py docs | reset
"""
import argparse
import sys
from pathlib import Path

import httpx
import psycopg
from rich.console import Console
from rich.markup import escape
from rich.panel import Panel
from rich.rule import Rule
from rich.table import Table
from rich.text import Text

from rag import config, db, evaluation, ollama, pipeline, retrieval
from rag.parser import find_files

console = Console()

# Any text that comes from the user or a document (questions, file names, chunk
# content) must go through escape() / Text(): otherwise rich treats "[...]" in it
# as formatting markup, mangling it or crashing on e.g. "[/bold]".


def step_title(n: int | str, name: str, ms: float | None = None) -> str:
    timing = f"  [dim]{ms:.0f} ms[/]" if ms is not None else ""
    return f"[bold cyan]STEP {n}[/] · [bold]{name}[/]{timing}"


def vec(sample: list[float], dims: int) -> str:
    return "[" + ", ".join(f"{x:+.4f}" for x in sample) + f", … ]  [dim]({dims} numbers)[/]"


# --------------------------------------------------------------------------- #
def cmd_setup(_args) -> None:
    console.print(Rule("Setup"))
    try:
        have = ollama.list_models()
    except httpx.ConnectError:
        sys.exit(f"Cannot reach Ollama at {config.OLLAMA_URL}. Run: docker compose up -d")

    for model in (config.EMBED_MODEL, config.LLM_MODEL):
        if any(m == model or m == f"{model}:latest" for m in have):
            console.print(f"✓ model [green]{model}[/] already downloaded")
            continue
        console.print(f"↓ pulling [yellow]{model}[/] (one-time download)…")
        last = ""
        for p in ollama.pull(model):
            status = p.get("status", "")
            if p.get("total"):
                pct = 100 * p.get("completed", 0) / p["total"]
                status = f"{status} {pct:5.1f}%"
            if status != last:
                console.print(f"   {status}", end="\r")
                last = status
        console.print(f"\n✓ model [green]{model}[/] ready")

    with db.connect() as conn:
        db.init_schema(conn)
    console.print(f"✓ database schema ready (vector dim = {config.EMBED_DIM})")


def cmd_ingest(args) -> None:
    files = find_files(Path(args.path))
    if not files:
        sys.exit(f"No .txt/.md/.pdf files found at {args.path}")

    with db.connect() as conn:
        for f in files:
            console.print(Rule(f"Ingesting {escape(f.name)}"))
            for ev in pipeline.ingest_file(conn, f, args.chunk_size, args.overlap):
                s, d, ms = ev["step"], ev["data"], ev["ms"]
                if s == "parse":
                    console.print(step_title(1, "PARSE  file → text", ms))
                    console.print(f"  {d['chars']:,} characters  [dim]“{escape(d['preview'])}”[/]")
                elif s == "skip":
                    console.print(f"  [yellow]skipped: {escape(d['reason'])}[/]")
                elif s == "chunk":
                    console.print(step_title(2, "CHUNK  text → pieces", ms))
                    console.print(f"  {d['count']} chunks (size ≤ {d['chunk_size']} chars, overlap {d['overlap']})")
                    t = Table(show_edge=False, pad_edge=False, box=None)
                    for col in ("#", "chars", "offsets", "starts with"):
                        t.add_column(col, style="dim" if col != "starts with" else None)
                    show = d["chunks"] if args.verbose else d["chunks"][:5]
                    for c in show:
                        t.add_row(str(c["index"]), str(c["chars"]), f"{c['start']}–{c['end']}", Text(c["preview"]))
                    console.print(t)
                    if len(show) < d["count"]:
                        console.print(f"  [dim]… {d['count'] - len(show)} more (use -v to show all)[/]")
                elif s == "embed_progress":
                    console.print(f"  embedding {d['done']}/{d['total']}…", end="\r")
                elif s == "embed":
                    console.print(step_title(3, "EMBED  chunk → vector", ms) + " " * 20)
                    console.print(f"  model [green]{d['model']}[/] · {d['count']} vectors")
                    console.print(f"  chunk 0 = {vec(d['sample'], d['dims'])}")
                elif s == "store":
                    console.print(step_title(4, "STORE  → PostgreSQL + pgvector", ms))
                    console.print(f"  document id {d['document_id']} · {d['chunks']} rows in `chunks`")


def run_query(conn, question: str, args, use_rag: bool) -> None:
    label = "WITH RAG" if use_rag else "WITHOUT RAG (model's own memory only)"
    console.print(Rule(f"[bold]{label}[/]"))
    n = 0
    for ev in pipeline.answer(conn, question, args.top_k, use_rag, args.temperature, args.min_score,
                                args.strategy, args.rerank):
        s, d, ms = ev["step"], ev["data"], ev["ms"]
        if s != "token":
            n += 1
        if s == "embed_query":
            console.print(step_title(n, "EMBED QUESTION  text → vector", ms))
            console.print(f"  input: [dim]“{escape(d['text'])}”[/]")
            console.print(f"  vector = {vec(d['sample'], d['dims'])}")
        elif s == "retrieve":
            how = d["strategy"] + (" + rerank" if d["rerank"] else "")
            console.print(step_title(n, f"RETRIEVE  top-{d['top_k']} chunks ({how})", ms))
            console.print("  [dim]" + "  ".join(f"{k.removesuffix('_ms')} {v:.0f} ms" for k, v in d["timings"].items()) + "[/]")
            t = Table(box=None, pad_edge=False)
            t.add_column("src"); t.add_column("score", justify="right"); t.add_column("document")
            t.add_column("chunk", justify="right"); t.add_column("content")
            rank = 0  # (not `n`: that's the step counter)
            for h in d["hits"]:
                color = "green" if h["score"] >= 0.7 else "yellow" if h["score"] >= 0.55 else "red"
                if h["kept"]:
                    rank += 1
                else:  # below --min-score: shown, but never reaches the prompt
                    color = "dim"
                t.add_row(f"\\[{rank}]" if h["kept"] else "[dim]drop[/]", f"[{color}]{h['score']:.3f}[/]", Text(h["document"]), str(h["chunk_index"]),
                          Text(" ".join(h["content"].split())[:90] + "…"))
            console.print(t)
            if not d["hits"]:
                console.print("  [red]no chunks in the database: run `ingest` first[/]")
        elif s == "prompt":
            console.print(step_title(n, "AUGMENT  build the prompt", ms))
            console.print(f"  {len(d['messages'])} messages · {d['chars']:,} characters")
            if args.show_prompt:
                for m in d["messages"]:
                    console.print(Panel(Text(m["content"]), title=m["role"], title_align="left",
                                        border_style="magenta", expand=False))
            console.print(step_title(n + 1, f"GENERATE  {config.LLM_MODEL} writes the answer"))
            console.print()
        elif s == "token":
            console.print(d["text"], end="", markup=False, highlight=False)
        elif s == "generate":
            tps = f" · {d['tokens_per_sec']} tok/s" if d["tokens_per_sec"] else ""
            console.print(f"\n\n  [dim]{ms / 1000:.1f}s · prompt {d['prompt_tokens']} tokens · "
                          f"answer {d['output_tokens']} tokens{tps}[/]")
        elif s == "done":
            console.print(f"  [dim]total {ms / 1000:.1f}s[/]")


def cmd_ask(args) -> None:
    with db.connect() as conn:
        if args.compare:
            run_query(conn, args.question, args, use_rag=False)
            console.print()
        run_query(conn, args.question, args, use_rag=not args.no_rag)


def cmd_eval(args) -> None:
    """Run the evaluation questions under several retrieval configurations and print a table."""
    configs = []
    for size in [None, *(args.chunk_sizes or [])]:  # None = the stored index
        for strategy, rr in [("vector", False), ("keyword", False), ("hybrid", False), ("vector", True), ("hybrid", True)]:
            configs.append({"id": f"{strategy}{'+rerank' if rr else ''}" + (f" @{size}" if size else ""), "strategy": strategy,
                            "rerank": rr, "chunk_size": size, "overlap": max(0, size // 5) if size else None})
    with db.connect() as conn:
        if not evaluation.list_questions(conn):
            console.print(f"loaded {evaluation.seed_questions(conn)} built-in questions")
    t = Table("configuration", "chunks", "hit@1", "hit@3", "hit@5", "MRR", "ms/question", title="Retrieval evaluation")
    for col in t.columns[1:]:
        col.justify = "right"
    with console.status("evaluating…"):
        for ev in evaluation.run(configs):
            d = ev["data"]
            if ev["step"] == "start":
                console.print(f"{d['questions']} questions over {d['documents']} documents ({len(d['skipped'])} skipped: their document isn't ingested)")
            elif ev["step"] == "error":
                sys.exit(d["message"])
            elif ev["step"] == "config":
                s = d["summary"]
                t.add_row(d["id"], str(d["chunks"]), f"{s['hit1']:.2f}", f"{s['hit3']:.2f}", f"{s['hit5']:.2f}", f"{s['mrr']:.3f}", f"{s['avg_ms']:.1f}")
    console.print(t)


def cmd_docs(_args) -> None:
    with db.connect() as conn:
        rows = db.list_documents(conn)
    if not rows:
        console.print("No documents yet. Run: python cli.py ingest /data/samples")
        return
    t = Table("id", "name", "chars", "chunks", "ingested")
    for r in rows:
        t.add_row(str(r["id"]), Text(r["name"]), f"{r['chars']:,}", str(r["chunks"]), r["created_at"].strftime("%Y-%m-%d %H:%M"))
    console.print(t)


def cmd_reset(args) -> None:
    with db.connect() as conn:
        db.reset(conn, drop=args.drop)
        if args.drop:
            db.init_schema(conn)
    console.print("✓ all documents and chunks deleted" + (" (tables recreated)" if args.drop else ""))


# --------------------------------------------------------------------------- #
def main() -> None:
    p = argparse.ArgumentParser(description="Transparent local RAG pipeline")
    sub = p.add_subparsers(dest="cmd", required=True)

    sub.add_parser("setup", help="pull Ollama models and create DB tables").set_defaults(fn=cmd_setup)

    pi = sub.add_parser("ingest", help="ingest a file or folder (.txt .md .pdf)")
    pi.add_argument("path")
    pi.add_argument("--chunk-size", type=int, default=config.CHUNK_SIZE)
    pi.add_argument("--overlap", type=int, default=config.CHUNK_OVERLAP)
    pi.add_argument("-v", "--verbose", action="store_true", help="show every chunk")
    pi.set_defaults(fn=cmd_ingest)

    pa = sub.add_parser("ask", help="ask a question")
    pa.add_argument("question")
    pa.add_argument("-k", "--top-k", type=int, default=config.TOP_K)
    pa.add_argument("-t", "--temperature", type=float, default=config.TEMPERATURE)
    pa.add_argument("--min-score", type=float, default=config.MIN_SCORE, help="drop retrieved chunks scoring below this (0 = keep all, default: %(default)s)")
    pa.add_argument("--strategy", choices=retrieval.STRATEGIES, default="vector", help="how to search (default: vector)")
    pa.add_argument("--rerank", action="store_true", help="re-score the best candidates with a cross-encoder")
    pa.add_argument("--no-rag", action="store_true", help="skip retrieval, ask the bare LLM")
    pa.add_argument("--compare", action="store_true", help="run without RAG, then with RAG")
    pa.add_argument("--show-prompt", action="store_true", help="print the exact prompt sent to the LLM")
    pa.set_defaults(fn=cmd_ask)

    pe = sub.add_parser("eval", help="measure retrieval quality (needs documents + questions: see README)")
    pe.add_argument("--chunk-sizes", type=int, nargs="*", help="also try these chunk sizes, e.g. --chunk-sizes 400 200")
    pe.set_defaults(fn=cmd_eval)

    sub.add_parser("docs", help="list ingested documents").set_defaults(fn=cmd_docs)
    pr = sub.add_parser("reset", help="delete all documents")
    pr.add_argument("--drop", action="store_true", help="also drop + recreate tables (after editing schema.sql)")
    pr.set_defaults(fn=cmd_reset)

    args = p.parse_args()
    if args.cmd == "ingest":
        if args.chunk_size < 50:
            p.error("--chunk-size must be at least 50")
        if not 0 <= args.overlap < args.chunk_size:
            p.error(f"--overlap must be between 0 and chunk-size - 1 ({args.chunk_size - 1})")
    if args.cmd == "ask":
        if args.top_k < 1:
            p.error("--top-k must be at least 1")
        if not 0 <= args.min_score <= 1:
            p.error("--min-score must be between 0 and 1")
        if not 0 <= args.temperature <= 2:
            p.error("--temperature must be between 0 and 2")
        if not args.question.strip():
            p.error("question is empty")
    try:
        args.fn(args)
    except psycopg.OperationalError as e:
        sys.exit(f"Cannot reach PostgreSQL ({e}). Run: docker compose up -d")
    except httpx.ConnectError:
        sys.exit(f"Cannot reach Ollama at {config.OLLAMA_URL}. Run: docker compose up -d")


if __name__ == "__main__":
    main()
