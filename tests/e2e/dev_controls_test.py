"""Browser test: every Advanced-mode developer control in the Simulation does what it says.

For each control it checks two things: the request the page sends carries the setting, and the
backend's result reflects it (chunk counts and sizes, number of hits, dimensions, rerank scores,
the system prompt in the prompt, the answer length, the export).

    docker run --rm --network host -v $PWD/tests/e2e:/e2e -v $PWD/tests/e2e/screenshots:/out \
        groundtruth-e2e python /e2e/dev_controls_test.py
"""
import json
import re
import sys
import urllib.request

from playwright.sync_api import expect, sync_playwright

URL = "http://localhost:5173"
API = "http://localhost:8000"
OUT = "/out"
SAMPLE = "aurora-cloud-employee-handbook.md"
QUESTION = "What is the hotel limit in London?"
results, console_errors, asks, ingests = [], [], [], []


def check(name, fn):
    try:
        fn()
        results.append((True, name, ""))
        print(f"  PASS  {name}", flush=True)
    except Exception as e:  # noqa: BLE001 - report every failure and keep going
        msg = str(e).splitlines()[0][:220]
        results.append((False, name, msg))
        print(f"  FAIL  {name}: {msg}", flush=True)


def ok(cond, msg=""):
    if not cond:
        raise AssertionError(msg or "condition was false")


def on_request(req):
    if req.method != "POST":
        return
    if req.url.endswith("/api/ask"):
        asks.append(json.loads(req.post_data or "{}"))
    elif "/api/ingest/samples" in req.url or "/rechunk" in req.url:
        ingests.append(json.loads(req.post_data or "{}"))


with sync_playwright() as p:
    page = p.chromium.launch().new_page(viewport={"width": 1440, "height": 1000})
    page.on("console", lambda m: m.type == "error" and console_errors.append(m.text))
    page.on("pageerror", lambda e: console_errors.append(f"pageerror: {e}"))
    page.on("request", on_request)
    expect.set_options(timeout=90_000)
    page.goto(URL)
    page.evaluate("localStorage.clear(); localStorage.setItem('groundtruth-rag:dev-folds', JSON.stringify({'*': true})); localStorage.setItem('groundtruth-rag:sim-tab', 'dev')")  # open every folded section
    page.reload()

    sim = page.locator(".sim")
    dev = sim.locator(".dev")
    data = sim.locator(".panel__data")
    kicker = sim.locator(".panel__kicker").first
    nxt = sim.get_by_role("button", name=re.compile(r"^(Next|Ask a question) →$"))

    def to_step(n):
        sim.locator(".steps__pill").nth(n - 1).click()
        expect(kicker).to_contain_text(f"Step {n} of 11")

    def slider(label, value):
        el = dev.get_by_label(label, exact=True)
        el.evaluate("(el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(v));"
                    " el.dispatchEvent(new Event('input', { bubbles: true })); }", value)

    def seg(group, option):
        dev.get_by_role("group", name=group).get_by_role("button", name=option, exact=True).click()

    def stat(label):
        return dev.locator(".dev__stats div").filter(has=page.locator("dt", has_text=re.compile(f"^{re.escape(label)}$", re.I))).locator("dd")

    print("mode switch")
    page.get_by_role("group", name="Learning mode").get_by_role("button", name="Advanced").click()
    check("developer controls appear in Advanced mode", lambda: expect(dev).to_be_visible())

    print("1 Upload: chunk mode, size, overlap")
    seg("Mode", "Sentence")
    slider("Chunk size", 400)
    slider("Overlap", 60)
    check("chunk size label updates", lambda: expect(dev).to_contain_text("Chunk size: 400 chars"))
    sim.get_by_role("button", name=SAMPLE).click()
    expect(data).to_contain_text("ready, press Next")
    check("sample ingest sends size, overlap and mode", lambda: ok(ingests[-1] == {"chunk_size": 400, "overlap": 60, "mode": "sentence"}, str(ingests[-1:])))

    print("2 Read: text stats")
    to_step(2)
    check("paragraph count shown", lambda: expect(stat("Paragraphs")).to_have_text(re.compile(r"^\d+$")))
    check("chunk estimate follows the size setting", lambda: expect(stat("Chunks at current settings")).to_have_text(re.compile(r"≈ \d+")))

    print("3 Chunk: stats, histogram, re-chunk")
    to_step(3)
    check("mode reported as sentence", lambda: expect(stat("Mode")).to_have_text("sentence"))
    check("size / overlap reported", lambda: expect(stat("Size / overlap")).to_have_text("400 / 60"))
    max_size = lambda: int(stat("Min · avg · max").inner_text().split("·")[-1])
    check("no chunk longer than 400", lambda: ok(max_size() <= 400, str(max_size())))
    check("histogram drawn", lambda: expect(dev.locator(".dev__hist i")).to_have_count(10))
    sentence_count = int(stat("Chunks").inner_text().replace(",", ""))
    rechunk = dev.get_by_role("button", name="Re-chunk this document")
    check("re-chunk disabled while settings match", lambda: expect(rechunk).to_be_disabled())
    seg("Mode", "Fixed")
    slider("Chunk size", 1200)
    slider("Overlap", 100)
    check("re-chunk enabled after a change", lambda: expect(rechunk).to_be_enabled())
    rechunk.click()
    check("re-chunk reports fixed mode", lambda: expect(stat("Mode")).to_have_text("fixed"))
    check("re-chunk sends the new settings", lambda: ok(ingests[-1] == {"chunk_size": 1200, "overlap": 100, "mode": "fixed"}, str(ingests[-1:])))
    check("bigger chunks → fewer chunks", lambda: ok(int(stat("Chunks").inner_text().replace(",", "")) < sentence_count))
    check("fixed chunks are exactly 1200 (except the last)", lambda: ok(max_size() == 1200, str(max_size())))
    # back to the defaults for the question tests
    # Reset all puts the settings back AND re-chunks the document with them
    check("re-chunk finished", lambda: expect(rechunk).to_have_text("Re-chunk this document"))
    dev.get_by_role("button", name="Reset all").click()
    check("reset confirms it is re-chunking", lambda: expect(dev.locator(".dev__flash")).to_contain_text("Re-chunking the document with the defaults"))
    check("reset re-chunks to 800 / 150 smart", lambda: (expect(stat("Size / overlap")).to_have_text("800 / 150"), expect(stat("Mode")).to_have_text("smart")))
    check("reset sliders back to defaults", lambda: expect(dev).to_contain_text("Chunk size: 800 chars"))
    check("button shows All defaults afterwards", lambda: expect(dev.get_by_role("button", name="All defaults")).to_be_disabled())
    expect(data).to_contain_text("chunks")

    print("4 Embed: vector preview and dimensions")
    to_step(4)
    check("storage per vector shown", lambda: expect(stat("Per vector")).to_have_text("3,080 bytes"))
    check("embedding speed shown", lambda: expect(stat("Embedding speed")).to_contain_text("chunks/s"))
    seg("Embedding dimensions used for search", "256")
    check("dimension hint explains truncation", lambda: expect(dev).to_contain_text("Only the first 256 of 768"))

    print("5 Store")
    to_step(5)
    check("search dims reflect the choice", lambda: expect(stat("Search dims")).to_have_text("256 (full scan)"))

    print("6 Ask: retrieval settings")
    to_step(6)
    seg("Search strategy", "Hybrid")
    slider("Top-k", 6)
    slider("Minimum score", 0.3)
    dev.get_by_role("checkbox", name=re.compile("Rerank")).check()
    sim.get_by_label("Your question").fill(QUESTION)
    sim.locator("form.ask button[type=submit]").click()
    expect(kicker).to_contain_text("Step 7 of 11")
    req = lambda: asks[-1]
    check("ask sends strategy, top-k, min score, rerank, dims",
          lambda: ok({k: req()[k] for k in ("strategy", "top_k", "threshold", "rerank", "dims")} ==
                     {"strategy": "hybrid", "top_k": 6, "threshold": 0.3, "rerank": True, "dims": 256}, str(req())))
    check("7 Embed Q: 256 dims selected", lambda: expect(dev.get_by_role("group", name="Embedding dimensions used for search").get_by_role("button", name="256")).to_have_attribute("aria-pressed", "true"))

    print("8 Search: ranking table")
    nxt.click()
    rows = dev.locator(".dev__table tbody tr")
    check("table has top-k = 6 rows", lambda: expect(rows).to_have_count(6))
    check("hybrid fills the RRF column", lambda: ok(rows.first.locator("td[data-col=rrf]").inner_text() != "–"))
    check("rerank scores filled", lambda: ok(rows.first.locator("td[data-col=rerank]").inner_text() != "–"))
    check("rerank timing reported", lambda: expect(dev.locator("h3", has_text="Ranking details")).to_contain_text("rerank"))
    # raising the min score and re-running drops chunks
    slider("Minimum score", 0.9)
    dev.get_by_role("button", name="Re-run this question with these settings").click()
    check("re-run with min 0.9 drops every chunk", lambda: expect(rows.locator("td[data-col=used]", has_text="✓")).to_have_count(0))
    check("re-run sent the new threshold", lambda: ok(req()["threshold"] == 0.9, str(req())))

    seg("Search strategy", "Keyword")
    slider("Minimum score", 0)
    dev.get_by_role("button", name="Re-run this question with these settings").click()
    check("keyword search sends strategy=keyword", lambda: ok(req()["strategy"] == "keyword", str(req())))
    check("keyword hits all have a keyword rank", lambda: ok(all(t != "–" for t in rows.locator("td[data-col=krank]").all_inner_texts()), rows.locator("td[data-col=krank]").all_inner_texts()))

    print("reset on a question step re-runs the question")
    expect(dev.get_by_role("button", name="Re-run this question with these settings")).to_be_enabled()
    n_asks = len(asks)
    dev.get_by_role("button", name="Reset all").click()
    check("reset confirms it is re-running", lambda: expect(dev.locator(".dev__flash")).to_contain_text("Re-running the question with the defaults"))
    check("reset re-ran the question with defaults", lambda: ok(len(asks) == n_asks + 1 and asks[-1]["top_k"] == 4 and asks[-1]["strategy"] == "hybrid" and asks[-1]["threshold"] == 0.55, str(asks[-1:])))
    check("ranking table back to 4 rows", lambda: expect(rows).to_have_count(4))

    print("9 Augment: system prompt")
    nxt.click()
    expect(kicker).to_contain_text("Step 9 of 11")
    custom = "You are a test assistant. Reply in one short sentence and cite sources like [1]."
    dev.get_by_label("System prompt").fill(custom)
    check("prompt marked customised", lambda: expect(dev.locator("h3", has_text="System prompt")).to_contain_text("customised"))
    dev.get_by_role("button", name="Re-run this question with these settings").click()
    check("ask sends the custom system prompt", lambda: ok(req().get("system_prompt") == custom, str(req())))
    check("the prompt the model got starts with it", lambda: expect(data).to_contain_text("You are a test assistant"))
    dev.get_by_role("button", name="Use the default").click()
    check("default prompt restored", lambda: expect(dev.get_by_label("System prompt")).to_have_value(re.compile("ONLY the provided context")))

    print("10 Generate: model, temperature, max tokens")
    nxt.click()
    expect(kicker).to_contain_text("Step 10 of 11")
    check("model list loaded", lambda: expect(dev.get_by_label("Model").locator("option")).to_have_count(1))
    slider("Temperature", 0.8)
    slider("Max answer tokens", 16)
    dev.get_by_role("button", name="Re-run this question with these settings").click()
    check("ask sends temperature and max tokens", lambda: ok(req()["temperature"] == 0.8 and req()["max_tokens"] == 16, str(req())))
    check("answer stopped at 16 tokens", lambda: expect(stat("Answer tokens")).to_have_text(re.compile(r"^(1[0-6]|[1-9])$")))

    print("11 Answer: reproduce and export")
    nxt.click()
    expect(kicker).to_contain_text("Step 11 of 11")
    check("cURL carries the settings", lambda: expect(dev.locator(".dev__code")).to_contain_text('"max_tokens":16'))
    with page.expect_download() as dl:
        dev.get_by_role("button", name="Download run (JSON)").click()
    trace = json.loads(open(dl.value.path(), encoding="utf-8").read())
    check("exported JSON has settings, retrieval, prompt and answer",
          lambda: ok(all(trace.get(k) for k in ("settings", "request", "retrieval", "prompt", "answer")), str(list(trace))))

    print("beginner mode ignores the knobs")
    page.get_by_role("group", name="Learning mode").get_by_role("button", name="Beginner").click()
    check("developer controls hidden", lambda: expect(dev).to_have_count(0))
    sim.get_by_role("button", name="Ask another question").click()
    sim.get_by_label("Your question").fill(QUESTION)
    sim.locator("form.ask button[type=submit]").click()
    expect(kicker).to_contain_text("Step 7 of 11")
    check("beginner ask uses the defaults", lambda: ok(req()["top_k"] == 4 and req()["dims"] == 768 and "max_tokens" not in req(), str(req())))

    page.screenshot(path=f"{OUT}/dev-controls.png")
    check("no console errors", lambda: ok(not console_errors, console_errors[0] if console_errors else ""))

# leave the database as we found it
for d in json.load(urllib.request.urlopen(f"{API}/api/documents")):
    if d["name"] == SAMPLE:
        urllib.request.urlopen(urllib.request.Request(f"{API}/api/documents/{d['id']}", method="DELETE"))

passed = sum(r[0] for r in results)
print(f"\n{passed}/{len(results)} passed")
sys.exit(0 if passed == len(results) else 1)
