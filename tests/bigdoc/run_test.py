"""End-to-end test of the RAG pipeline on a large document with a known answer key.

Checks each stage on its own, so a failure points at the stage that broke:
  1. Ingest    the document is parsed, chunked, embedded and stored; every fact in the answer key
               survives chunking (it appears whole inside at least one stored chunk).
  2. Retrieve  for each question, is the chunk holding the answer in the top 1 / 4 / 10? (no LLM)
  3. Answer    the full pipeline (top 4, minimum score 0.55, --strategy vector|hybrid): does the answer
               contain the expected value and cite a source? For questions the document can't
               answer, does it say "I don't know" instead of inventing something?

Writes a Markdown report. Uses only the standard library, so it runs in any Python 3.10+.

    python run_test.py [--api http://localhost:8000] [--report report.md]
"""
import argparse
import json
import re
import sys
import time
import urllib.request
from collections import defaultdict
from pathlib import Path

HERE = Path(__file__).parent
DOC = "meridian-valley-railway-operations-manual.md"
MIN_SCORE = 0.55  # the threshold the app's Simulation uses
TOP_K = 4


def call(api, method, path, body=None, timeout=600):
    req = urllib.request.Request(api + path, method=method, data=None if body is None else json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())


def sse(api, path, body=None, raw=None, ctype="application/json"):
    """Yield the events of a server-sent-event stream."""
    req = urllib.request.Request(api + path, method="POST", data=raw if raw is not None else json.dumps(body or {}).encode(),
                                 headers={"Content-Type": ctype})
    with urllib.request.urlopen(req, timeout=900) as r:
        for raw in r:
            line = raw.decode("utf-8").strip()
            if line.startswith("data:"):
                yield json.loads(line[5:])


def upload(api, path: Path):
    """POST a file to /api/ingest as multipart/form-data, the way the browser uploads it."""
    boundary = "----groundtruth" + str(time.time_ns())
    body = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"files\"; filename=\"{path.name}\"\r\n"
            f"Content-Type: application/octet-stream\r\n\r\n").encode() + path.read_bytes() + f"\r\n--{boundary}--\r\n".encode()
    return sse(api, "/api/ingest", raw=body, ctype=f"multipart/form-data; boundary={boundary}")


def norm(s):
    return re.sub(r"\s+", " ", s).casefold()


def contains_answer(text, expected):
    """Every expected value must appear as a whole word (alternatives separated by |)."""
    t = norm(text)
    return all(any(re.search(rf"(?<![\w]){re.escape(norm(alt))}(?![\w])", t) for alt in e.split("|")) for e in expected)


def is_idk(text):
    return bool(re.search(r"(don.?t|do not) know", text, re.I))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--api", default="http://localhost:8000")
    ap.add_argument("--report", default=str(HERE / "report.md"))
    ap.add_argument("--strategy", default="vector", choices=["vector", "hybrid"], help="retrieval used for the full answers")
    ap.add_argument("--file", help="upload this file instead of the bundled 68 KB manual (e.g. a --scale'd one from make_doc.py)")
    ap.add_argument("--keep", action="store_true", help="keep the document in the database afterwards")
    ap.add_argument("--questions", default=str(HERE / "questions.json"), help="answer key made by make_doc.py for that file")
    args = ap.parse_args()
    api = args.api
    Q = json.loads(Path(args.questions).read_text(encoding="utf-8"))
    global DOC
    DOC = Path(args.file).name if args.file else DOC
    answerable = [q for q in Q if q["answer"]]
    out = []
    ok_all = True

    # ------------------------------------------------------------------ 1. ingest
    print("1. ingest")
    for d in call(api, "GET", "/api/documents"):
        if d["name"] == DOC:
            call(api, "DELETE", f"/api/documents/{d['id']}")
    t0 = time.perf_counter()
    events = list(upload(api, Path(args.file)) if args.file else sse(api, f"/api/ingest/samples?name={DOC}"))
    ingest_s = time.perf_counter() - t0
    by = {e["step"]: e for e in events}
    if "error" in by or "store" not in by:
        print("   ingest failed:", by.get("error"))
        sys.exit(1)
    doc_id = by["store"]["data"]["document_id"]
    detail = call(api, "GET", f"/api/documents/{doc_id}")
    chunks = detail["chunks"]
    chars = by["parse"]["data"]["chars"]
    sizes = [len(c["content"]) for c in chunks]
    lost = [q for q in answerable if not any(norm(q["snippet"]) in norm(c["content"]) for c in chunks)]
    print(f"   {chars:,} chars → {len(chunks)} chunks in {ingest_s:.1f}s; facts not intact in any chunk: {len(lost)}")
    out += ["# RAG pipeline test — large document", "",
            f"Document: `{DOC}` · {chars:,} characters · generated by `make_doc.py` (fictional; answers known).", "",
            "## 1. Ingest", "",
            "| Check | Result |", "|---|---|",
            f"| Parsed | {chars:,} characters |",
            f"| Chunks stored | {len(chunks)} (sizes {min(sizes)}–{max(sizes)} chars, avg {sum(sizes) // len(sizes)}) |",
            f"| Embedding dims | {by['embed']['data'].get('dims', '?')} |",
            f"| Time | {ingest_s:.1f} s |",
            f"| Answer-key facts intact in a chunk | {len(answerable) - len(lost)} / {len(answerable)} |", ""]
    if lost:
        ok_all = False
        out += ["Facts split across chunks:", ""] + [f"- {q['question']} (`{q['snippet']}`)" for q in lost] + [""]

    # ------------------------------------------------------------------ 2. retrieval
    print("2. retrieval")
    rows = []
    stats = defaultdict(lambda: {"n": 0, "h1": 0, "h4": 0, "h10": 0, "mrr": 0.0})
    for strategy in ("vector", "hybrid"):
        for q in answerable:
            r = call(api, "POST", "/api/retrieve", {"question": q["question"], "top_k": 10, "strategy": strategy})
            rank = next((i for i, h in enumerate(r["hits"], 1)
                         if h["document"] == DOC and norm(q["snippet"]) in norm(h["content"])), None)
            for key in (f"{strategy}|all", f"{strategy}|{q['category']}"):
                s = stats[key]
                s["n"] += 1
                s["h1"] += rank == 1
                s["h4"] += bool(rank and rank <= 4)
                s["h10"] += bool(rank)
                s["mrr"] += 1 / rank if rank else 0
            if strategy == "vector":
                rows.append((q, rank, r["hits"][0]["score"] if r["hits"] else 0))
    out += ["## 2. Retrieval (no LLM)", "",
            "Is the chunk that holds the answer among the top results? Default strategy is `vector`; `hybrid` adds keyword search.", "",
            "| Strategy | Questions | Category | hit@1 | hit@4 (what the app uses) | hit@10 | MRR |", "|---|---|---|---|---|---|---|"]
    for key in sorted(stats, key=lambda k: (k.split("|")[0], k.split("|")[1] != "all", k)):
        s = stats[key]
        strat, cat = key.split("|")
        out.append(f"| {strat} | {s['n']} | {cat} | {s['h1'] / s['n']:.0%} | {s['h4'] / s['n']:.0%} | {s['h10'] / s['n']:.0%} | {s['mrr'] / s['n']:.2f} |")
        print(f"   {strat:6} {cat:8} hit@1 {s['h1'] / s['n']:.0%}  hit@4 {s['h4'] / s['n']:.0%}  hit@10 {s['h10'] / s['n']:.0%}")
    missed = [(q, rank) for q, rank, _ in rows if not rank or rank > TOP_K]
    if missed:
        out += ["", "Vector search did not put the answer in the top 4 for:", ""]
        out += [f"- {q['question']} → {'rank ' + str(rank) if rank else 'not in top 10'}" for q, rank in missed]
    out.append("")

    # ------------------------------------------------------------------ 3. full answers
    print("3. answers (LLM)")
    res = defaultdict(lambda: [0, 0])
    lines = []
    t0 = time.perf_counter()
    for q in Q:
        evs = list(sse(api, "/api/ask", {"question": q["question"], "top_k": TOP_K, "threshold": MIN_SCORE, "strategy": args.strategy}))
        gen = next((e["data"] for e in evs if e["step"] == "generate"), {})
        ret = next((e["data"] for e in evs if e["step"] == "retrieve"), {})
        ans = gen.get("answer", "")
        kept = [h for h in ret.get("hits", []) if h.get("kept")]
        if q["answer"]:
            correct = contains_answer(ans, q["answer"])
            cited = bool(re.search(r"\[\d+\]", ans))
            ok = correct and cited
            why = "" if ok else ("wrong or missing value" if not correct else "no citation")
        else:
            ok = is_idk(ans)
            why = "" if ok else "answered instead of saying it doesn't know"
        res[q["category"]][0] += ok
        res[q["category"]][1] += 1
        res["all"][0] += ok
        res["all"][1] += 1
        mark = "✅" if ok else "❌"
        print(f"   {mark} {q['question'][:70]}")
        lines.append(f"| {mark} | {q['category']} | {q['question']} | {' / '.join(q['answer']) or '(not in document)'} | "
                     f"{len(kept)} | {ans.strip().replace('|', '/').replace(chr(10), ' ')[:180]} | {why} |")
    ask_s = time.perf_counter() - t0
    out += ["## 3. Full pipeline answers (LLM)", "",
            f"Retrieval `{args.strategy}`, top {TOP_K} chunks, minimum score {MIN_SCORE}. An answerable question passes when the answer "
            "contains the expected value **and** cites a source; an unanswerable one passes when the model says it doesn't know.", "",
            "| Category | Passed |", "|---|---|"]
    for cat in ["policy", "station", "fleet", "incident", "unanswerable", "all"]:
        if cat in res:
            p, n = res[cat]
            out.append(f"| {'**all**' if cat == 'all' else cat} | {'**' if cat == 'all' else ''}{p} / {n} ({p / n:.0%}){'**' if cat == 'all' else ''} |")
    out += ["", f"{len(Q)} questions in {ask_s:.0f} s ({ask_s / len(Q):.1f} s each).", "",
            "| | Category | Question | Expected | Chunks used | Answer | Problem |", "|---|---|---|---|---|---|---|", *lines, ""]
    Path(args.report).write_text("\n".join(out), encoding="utf-8")
    if not args.keep:  # leave the database as we found it, so other tests aren't affected
        call(api, "DELETE", f"/api/documents/{doc_id}")
    p, n = res["all"]
    print(f"\nanswers: {p}/{n} passed · report: {args.report}")
    sys.exit(0 if ok_all and p == n else 1)


if __name__ == "__main__":
    main()
