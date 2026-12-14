"""Unit tests for the pure logic (no database, no models). Run inside the backend container:

    docker compose exec backend python test_units.py
"""
import math
import sys

import numpy as np

from rag import evaluation, projection, retrieval, techniques
from rag.chunker import chunk_text

failures = 0


def check(name, ok, detail=""):
    global failures
    failures += not ok
    print(f"  {'PASS' if ok else 'FAIL'}  {name}" + (f"  ({detail})" if detail else ""))


print("tokens")
t = retrieval.tokens("What does error E-17 mean? E-17 and CVE-2026-1187, v4.2.1")
check("keeps codes whole", "E-17" in t and "CVE-2026-1187" in t and "v4.2.1" in t, str(t))
check("de-duplicates, keeps order", t.count("E-17") == 1 and t.index("What") < t.index("E-17"))
check("empty / punctuation only", retrieval.tokens("?!  ...") == [])
check("capped", len(retrieval.tokens(" ".join(f"w{i}" for i in range(100)))) == 40)

print("identifiers")
ids = retrieval.identifiers("Which extension for incident code MV-683? Also E-17, ER26500, CVE-2026-1187, room 4471, v2 and 12")
check("codes with letters and digits", {"MV-683", "E-17", "ER26500", "CVE-2026-1187", "v2"} <= set(ids), str(ids))
check("long numbers count, short ones don't", "4471" in ids and "12" not in ids, str(ids))
check("plain words are not identifiers", retrieval.identifiers("How many dogs can one passenger bring?") == [])

print("rrf")
f = retrieval.rrf([[1, 2, 3], [3, 2, 1]], k=60)
check("matches the formula", math.isclose(f[2], 2 / 62) and math.isclose(f[1], 1 / 61 + 1 / 63))
f = retrieval.rrf([[10, 20], [10, 30]], k=60)
check("agreement between lists wins", f[10] > f[20] and f[10] > f[30])
check("an item in one list still counts", math.isclose(retrieval.rrf([[7]], k=60)[7], 1 / 61))
check("no lists, no scores", retrieval.rrf([]) == {})

print("bm25")
post = lambda i, w, tf=1, dl=100: {"id": i, "lexeme": w, "tf": tf, "dl": dl}
# 4 chunks; "common" is in 3 of them, "rare" in 1
postings = [post(1, "rare"), post(2, "common"), post(3, "common"), post(4, "common")]
s = retrieval.bm25(postings, n=4, avgdl=100)
check("a rare word outscores a common one", s[1] > s[2], f"{s[1]:.3f} > {s[2]:.3f}")
s = retrieval.bm25([post(1, "w", tf=1), post(2, "w", tf=5), post(3, "x")], n=10, avgdl=100)
check("more occurrences score higher", s[2] > s[1])
s = retrieval.bm25([post(1, "w", tf=1), post(2, "w", tf=2), post(3, "w", tf=4), post(4, "w", tf=8)], n=10, avgdl=100)
check("with diminishing returns", (s[2] - s[1]) > (s[3] - s[2]) > (s[4] - s[3]))
s = retrieval.bm25([post(1, "w", dl=50), post(2, "w", dl=400)], n=10, avgdl=100)
check("a long chunk is discounted", s[1] > s[2])
check("matches two words → sums", retrieval.bm25([post(1, "a"), post(1, "b")], 5, 100)[1] > retrieval.bm25([post(1, "a")], 5, 100)[1])
check("no postings → empty", retrieval.bm25([], 5, 100) == {})

print("evaluation")
q = {"expected_doc": "a.md", "snippet": "up to  5 DAYS"}
h = lambda doc, text: {"document": doc, "content": text}
check("snippet match ignores case and whitespace", evaluation.is_hit(h("a.md", "You get Up to 5\nDays off"), q))
check("right text, wrong document is a miss", not evaluation.is_hit(h("b.md", "up to 5 days"), q))
check("first_rank finds the position", evaluation.first_rank([h("b.md", "x"), h("a.md", "nothing"), h("a.md", "up to 5 days")], q) == 3)
check("first_rank: none when absent", evaluation.first_rank([h("a.md", "nothing")], q) is None)
s = evaluation.summarize([1, 2, None, 5], [1.0, 3.0, 2.0, 2.0])
check("hit@1/3/5", (s["hit1"], s["hit3"], s["hit5"]) == (0.25, 0.5, 0.75), str((s["hit1"], s["hit3"], s["hit5"])))
check("MRR = (1 + 1/2 + 0 + 1/5) / 4", math.isclose(s["mrr"], (1 + 0.5 + 0.2) / 4))
check("average latency", math.isclose(s["avg_ms"], 2.0))
check("empty run doesn't divide by zero", evaluation.summarize([], [])["mrr"] == 0)

print("projection")
rng = np.random.default_rng(0)
vecs = [rng.normal(size=768) for _ in range(12)]
p = projection.project(vecs, list(vecs[0]))
check("one 2D point per chunk", len(p["points"]) == 12 and all(len(x) == 2 for x in p["points"]))
check("variance shares are valid", 0 < p["explained"][0] >= p["explained"][1] >= 0 and sum(p["explained"]) <= 1 + 1e-9)
check("a query equal to a chunk lands on it", np.allclose(p["query"], p["points"][0], atol=1e-6))
check("empty input", projection.project([])["points"] == [])
p1 = projection.project([vecs[0]])
check("a single chunk doesn't crash", len(p1["points"]) == 1)

print("chunker (regression)")
text = "word " * 500
ch = chunk_text(text, 200, 40)
check("every chunk within the size limit", all(len(c.text) <= 200 for c in ch), f"{len(ch)} chunks")
check("chunks overlap", all(ch[i + 1].start < ch[i].end for i in range(len(ch) - 1)))

print("chunk modes")
doc = "First sentence here. Second one follows! A third? " * 30 + "\n\nNew paragraph with more words. " * 20
for mode in ("smart", "fixed", "sentence"):
    ch = chunk_text(doc, 200, 40, mode)
    check(f"{mode}: within size", all(len(c.text) <= 200 for c in ch), f"{len(ch)} chunks")
    check(f"{mode}: offsets point at the text", all(doc[c.start:c.end] == c.text for c in ch))
    check(f"{mode}: covers the end", ch[-1].end >= len(doc.rstrip()) - 1)
fx = chunk_text("abcdefghij" * 10, 30, 10, "fixed")
check("fixed cuts exactly every size-overlap chars", [c.start for c in fx[:3]] == [0, 20, 40])
st = chunk_text(doc, 200, 40, "sentence")
check("sentence chunks end on a sentence end", all(c.text[-1] in ".!?" for c in st[:-1]), str([c.text[-12:] for c in st[:3]]))
try:
    chunk_text(doc, 200, 40, "nope"); check("unknown mode rejected", False)
except ValueError:
    check("unknown mode rejected", True)

print("mmr")
e = lambda *v: np.array(v, dtype=np.float32) / np.linalg.norm(v)
vecs = {1: e(1, 0), 2: e(0.99, 0.14), 3: e(0, 1)}  # 1 and 2 are near-copies, 3 is different
sim = {1: 0.9, 2: 0.89, 3: 0.6}
check("lambda=1 is plain relevance order", techniques.mmr(sim, vecs, [1, 2, 3], 2, 1.0) == [1, 2])
check("lower lambda skips the near-copy", techniques.mmr(sim, vecs, [1, 2, 3], 2, 0.5) == [1, 3])
check("never more than k", len(techniques.mmr(sim, vecs, [1, 2, 3], 5, 0.5)) == 3)

print("grounding")
kept = [{"content": "Hotels in London are capped at €260 per night."}, {"content": "Employees get 25 vacation days."}]
g = techniques.grounding("The hotel limit in London is €260 per night [1]. You get 30 vacation days [2]. Also, parking is free.", kept)
check("supported sentence", g[0]["verdict"] == "supported", str(g[0]))
check("wrong number is weak", g[1]["verdict"] == "weak" and "30" in g[1]["reason"], str(g[1]))
check("no citation is uncited", g[2]["verdict"] == "uncited")
check("I don't know is abstained", techniques.grounding("I don't know based on the provided documents.", kept)[0]["verdict"] == "abstained")
g2 = techniques.grounding("The limit is €260 per night in London. [1] Employees get 25 vacation days. [2]", kept)
check("citation after the full stop stays with its sentence", [x["verdict"] for x in g2] == ["supported", "supported"], str(g2))
check("citing a missing source is weak", techniques.grounding("It is €260 [5].", kept)[0]["verdict"] == "weak")

print(f"\n{'ALL PASSED' if not failures else f'{failures} FAILED'}")
sys.exit(1 if failures else 0)
