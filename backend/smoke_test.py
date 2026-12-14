"""End-to-end smoke test for the Phase 2 API. Run inside the backend container:

    docker compose exec backend python smoke_test.py

Uploads a throwaway document, asks about it over SSE, checks every step event
arrives in order, then deletes the document again. Leaves your data untouched.
"""
import json
import sys
import time

import httpx

API = "http://localhost:8000"
DOC = "smoke-test-doc.md"
TEXT = "# Smoke test\n\nThe launch code for Project Heron is TEAL-4471. It was set on 3 March.\n"
client = httpx.Client(base_url=API, timeout=120)
failures = 0


def check(name: str, ok: bool, detail: str = "") -> None:
    global failures
    failures += not ok
    print(f"  {'PASS' if ok else 'FAIL'}  {name}" + (f"  ({detail})" if detail else ""))


def sse_events(method: str, path: str, **kw) -> list[dict]:
    """Read an SSE stream and return the decoded events, in arrival order."""
    events = []
    with client.stream(method, path, **kw) as r:
        r.raise_for_status()
        for line in r.iter_lines():
            if line.startswith("data: "):
                events.append(json.loads(line[6:]))
    return events


print("health / config")
h = client.get("/api/health").json()
check("database + ollama + models ready", h["ok"], json.dumps(h))
cfg = client.get("/api/config").json()
check("config has defaults", "top_k" in cfg["defaults"])

print("ingest (upload)")
ev = sse_events("POST", "/api/ingest", files={"files": (DOC, TEXT.encode())}, data={"chunk_size": "300", "overlap": "50"})
steps = [e["step"] for e in ev if e["step"] != "embed_progress"]
check("ingest step order", steps == ["file", "parse", "chunk", "embed", "store", "done"], " → ".join(steps))
doc_id = next((e["data"]["document_id"] for e in ev if e["step"] == "store"), None)
check("document stored", doc_id is not None)

print("document detail")
d = client.get(f"/api/documents/{doc_id}").json()
check("chunk offsets slice the source text", all(d["content"][c["start_char"]:c["end_char"]] == c["content"] for c in d["chunks"]))

print("ask with RAG")
t0 = time.time()
ev = sse_events("POST", "/api/ask", json={"question": "What is the launch code for Project Heron?", "top_k": 3})
steps = [e["step"] for e in ev if e["step"] != "token"]
check("ask step order", steps == ["embed_query", "retrieve", "prompt", "generate", "done"], " → ".join(steps))
hits = next(e["data"]["hits"] for e in ev if e["step"] == "retrieve")
check("top hit is the uploaded doc", hits and hits[0]["document"] == DOC, f"score {hits[0]['score'] if hits else '-'}")
tokens = [e for e in ev if e["step"] == "token"]
answer = next(e["data"]["answer"] for e in ev if e["step"] == "generate")
check("tokens streamed", len(tokens) > 1, f"{len(tokens)} tokens")
check("tokens add up to the answer", "".join(t["data"]["text"] for t in tokens) == answer)
check("answer contains the fact", "TEAL-4471" in answer, answer.strip()[:80])
print(f"        ({time.time() - t0:.1f}s)")

print("ask without RAG")
ev = sse_events("POST", "/api/ask", json={"question": "What is the launch code for Project Heron?", "use_rag": False})
steps = [e["step"] for e in ev if e["step"] != "token"]
check("no embed/retrieve steps", steps == ["prompt", "generate", "done"], " → ".join(steps))

print("validation")
check("blank question → 422", client.post("/api/ask", json={"question": "  "}).status_code == 422)
check("top_k=0 → 422", client.post("/api/ask", json={"question": "x", "top_k": 0}).status_code == 422)
check("bad file type → 400", client.post("/api/ingest", files={"files": ("x.exe", b"x")}).status_code == 400)

print("phase 4: experiments")
Q = "What is the launch code for Project Heron?"
r = client.post("/api/retrieve", json={"question": Q, "top_k": 3}).json()
check("retrieve (no LLM) returns flagged hits", r["hits"] and all("kept" in h for h in r["hits"]) and r["hits"][0]["document"] == DOC, f"{r['ms']} ms")
r = client.post("/api/retrieve", json={"question": Q, "top_k": 3, "threshold": 0.99}).json()
check("threshold 0.99 drops every hit", r["hits"] and not any(h["kept"] for h in r["hits"]))
ev = sse_events("POST", "/api/ask", json={"question": Q, "top_k": 3, "threshold": 0.99})
prompt = next(e["data"]["messages"][1]["content"] for e in ev if e["step"] == "prompt")
check("dropped chunks never reach the prompt", "TEAL-4471" not in prompt and "no relevant context" in prompt)
check("ask 'done' reports 0 sources", next(e["data"]["sources"] for e in ev if e["step"] == "done") == 0)
m = client.post("/api/map", json={"question": Q}).json()
check("map: a point per chunk + the question", len(m["points"]) >= 1 and m["query"] is not None and all(isinstance(p["x"], float) for p in m["points"]))
check("map without a question has no star", client.post("/api/map", json={}).json()["query"] is None)
cp = client.post("/api/chunk-preview", json={"doc_id": doc_id, "chunk_size": 50, "overlap": 10}).json()
check("chunk-preview re-chunks without storing", len(cp["chunks"]) >= 2 and len(client.get(f"/api/documents/{doc_id}").json()["chunks"]) == 1)
check("threshold out of range → 422", client.post("/api/ask", json={"question": "x", "threshold": 2}).status_code == 422)
check("chunk-preview unknown doc → 404", client.post("/api/chunk-preview", json={"doc_id": 999999, "chunk_size": 50, "overlap": 10}).status_code == 404)
ev = sse_events("POST", f"/api/documents/{doc_id}/rechunk", json={"chunk_size": 50, "overlap": 10})
new_id = next((e["data"]["document_id"] for e in ev if e["step"] == "store"), None)
check("rechunk streams and stores a new version", new_id is not None and new_id != doc_id)
if new_id:
    doc_id = new_id
    check("rechunked document has more chunks", len(client.get(f"/api/documents/{doc_id}").json()["chunks"]) >= 2)

# the phase 4 tests above re-chunked the document into 50-character pieces: put it back
ev = sse_events("POST", f"/api/documents/{doc_id}/rechunk", json={"chunk_size": 800, "overlap": 150})
doc_id = next(e["data"]["document_id"] for e in ev if e["step"] == "store")
check("restore default chunking (1 chunk)", len(client.get(f"/api/documents/{doc_id}").json()["chunks"]) == 1)

print("phase 5: strategies")
for strat in ("keyword", "hybrid"):
    r = client.post("/api/retrieve", json={"question": "TEAL-4471", "top_k": 3, "strategy": strat}).json()
    check(f"{strat}: an exact code finds its chunk first", r["hits"] and r["hits"][0]["document"] == DOC, r["hits"][0]["document"] if r["hits"] else "no hits")
r = client.post("/api/retrieve", json={"question": Q, "top_k": 3, "strategy": "hybrid"}).json()
check("hybrid hits carry fused + per-search ranks", all(h["fused_score"] > 0 and "vector_rank" in h and "keyword_rank" in h for h in r["hits"]))
r = client.post("/api/retrieve", json={"question": Q, "top_k": 3, "strategy": "hybrid", "rerank": True}).json()
rr = [h["rerank_score"] for h in r["hits"]]
check("rerank: scores present and sorted high → low", len(rr) == 3 and rr == sorted(rr, reverse=True) and "rerank_ms" in r["timings"], f"{r['timings'].get('rerank_ms')} ms")
check("rerank: pre_rank remembers the earlier position", all("pre_rank" in h for h in r["hits"]))
check("unknown strategy → 422", client.post("/api/retrieve", json={"question": "x", "strategy": "magic"}).status_code == 422)
ev = sse_events("POST", "/api/ask", json={"question": Q, "top_k": 3, "strategy": "hybrid", "rerank": True})
ret = next(e["data"] for e in ev if e["step"] == "retrieve")
check("ask streams strategy + timings in `retrieve`", ret["strategy"] == "hybrid" and ret["rerank"] is True and "rerank_ms" in ret["timings"])
check("ask answers with hybrid + rerank", "TEAL-4471" in next(e["data"]["answer"] for e in ev if e["step"] == "generate"))

print("phase 5: evaluation")
check("seed loads built-in questions", client.post("/api/eval/seed").json()["loaded"] >= 30)
check("snippet not in document → 422", client.post("/api/eval/questions", json={"question": "What is it?", "expected_doc": DOC, "snippet": "this text is absent"}).status_code == 422)
check("unknown document → 422", client.post("/api/eval/questions", json={"question": "What is it?", "expected_doc": "nope.md", "snippet": "TEAL"}).status_code == 422)
r = client.post("/api/eval/questions", json={"question": "What is the launch code for Project Heron?", "expected_doc": DOC, "snippet": "TEAL-4471"})
check("add a custom question", r.status_code == 200 and r.json()["builtin"] is False)
qid = r.json()["id"]
ev = sse_events("POST", "/api/eval/run", json={"configs": [
    {"id": "kw", "strategy": "keyword"},
    {"id": "hy-small", "strategy": "hybrid", "rerank": True, "chunk_size": 200, "overlap": 40},
]})
steps = [e["step"] for e in ev]
check("eval event order", steps[0] == "start" and steps[-1] == "done" and steps.count("config") == 2, " → ".join(steps))
cfgs = {e["data"]["id"]: e["data"] for e in ev if e["step"] == "config"}
mine = next(row for row in cfgs["kw"]["rows"] if row["id"] == qid)
check("custom question ranks first under keyword search", mine["rank"] == 1)
check("summary has hit@k, MRR, latency", all(k in cfgs["kw"]["summary"] for k in ("hit1", "hit3", "hit5", "mrr", "avg_ms")))
check("a different chunk size builds its own index", cfgs["hy-small"]["chunks"] > cfgs["kw"]["chunks"], f"{cfgs['hy-small']['chunks']} vs {cfgs['kw']['chunks']} chunks")
with __import__("psycopg").connect("postgresql://rag:rag@postgres:5432/rag") as c:
    left = c.execute("SELECT count(*) FROM information_schema.schemata WHERE schema_name LIKE 'eval\\_%'").fetchone()[0]
check("temporary index schemas are cleaned up", left == 0, f"{left} left")
live = client.get(f"/api/documents/{doc_id}").json()
check("the real index was not modified", len(live["chunks"]) == 1)
check("eval config validation (overlap ≥ size) → 422", client.post("/api/eval/run", json={"configs": [{"id": "x", "chunk_size": 100, "overlap": 100}]}).status_code == 422)
check("delete custom question", client.delete(f"/api/eval/questions/{qid}").status_code == 200)

print("cleanup")
check("delete test doc", client.delete(f"/api/documents/{doc_id}").status_code == 200)
check("deleted doc → 404", client.get(f"/api/documents/{doc_id}").status_code == 404)

print(f"\n{'ALL PASSED' if not failures else f'{failures} FAILED'}")
sys.exit(1 if failures else 0)
