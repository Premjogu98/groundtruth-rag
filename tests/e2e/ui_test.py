"""End-to-end UI test: drives a real Chromium through every feature of the UI."""
import re
import sys
import time

from playwright.sync_api import expect, sync_playwright

URL = "http://localhost:5173"
OUT = "/out"  # screenshots are written here (mounted from tests/e2e/screenshots)
results, console_errors = [], []

import urllib.request


def api_post(path):
    urllib.request.urlopen(urllib.request.Request(f"http://localhost:8000{path}", data=b"{}", method="POST", headers={"Content-Type": "application/json"}), timeout=120).read()


api_post("/api/reset")  # known starting state: the tests below load the sample documents themselves


def check(name, fn):
    try:
        fn()
        results.append((True, name, ""))
        print(f"  PASS  {name}", flush=True)
    except Exception as e:  # noqa: BLE001
        msg = str(e).splitlines()[0][:200]
        results.append((False, name, msg))
        print(f"  FAIL  {name}: {msg}", flush=True)


with sync_playwright() as p:
    browser = p.chromium.launch()
    page = browser.new_page(viewport={"width": 1440, "height": 1000})
    page.on("console", lambda m: m.type == "error" and console_errors.append(m.text))
    page.on("pageerror", lambda e: console_errors.append(f"pageerror: {e}"))
    expect.set_options(timeout=60_000)

    print("home")
    page.goto(URL)
    print("learning mode")
    mode = page.get_by_role("group", name="Learning mode")
    check("starts in Beginner mode", lambda: expect(mode.get_by_role("button", name="Beginner")).to_have_attribute("aria-pressed", "true"))
    check("Beginner hides the advanced tabs", lambda: expect(page.get_by_role("button", name="Compare", exact=True)).to_have_count(0))
    mode.get_by_role("button", name="Advanced").click()
    check("Advanced shows every tab", lambda: expect(page.get_by_role("button", name="Evaluate", exact=True)).to_be_visible())
    page.get_by_role("tab", name="Developer").click()
    check("Advanced adds developer controls to the Simulation", lambda: expect(page.locator(".dev")).to_be_visible())
    # a visitor lands on the Simulation tab; these checks start from Ask
    page.get_by_role("button", name="Ask", exact=True).first.click()
    status = page.locator("header details > summary")
    check("status pill summarises the services", lambda: expect(status).to_contain_text(re.compile("services ready|warming up")))
    status.click()
    check("status menu lists each service", lambda: expect(page.get_by_text("PostgreSQL + pgvector")).to_be_visible())
    check("both models shown", lambda: (expect(page.get_by_text("nomic-embed-text").first).to_be_visible(), expect(page.get_by_text("llama3.2:3b").first).to_be_visible()))
    status.click()
    check("how-it-works cards", lambda: expect(page.get_by_text("pgvector finds the chunks")).to_be_visible())
    page.screenshot(path=f"{OUT}/1-home.png")

    print("ingest samples")
    page.get_by_role("button", name="Load samples").click()
    check("switched to ingest tab", lambda: expect(page.get_by_text("Ingesting sample documents")).to_be_visible())
    check("both sample files stored", lambda: expect(page.get_by_text("View chunks in document →")).to_have_count(2))
    check("chunk/embed/store rows shown", lambda: (expect(page.get_by_text("3 · Embed").first).to_be_visible(), expect(page.get_by_text("4 · Store").first).to_be_visible()))
    check("raw event log present", lambda: expect(page.get_by_text("Raw SSE events")).to_be_visible())
    page.screenshot(path=f"{OUT}/2-ingest.png", full_page=True)

    print("document view")
    page.get_by_text("View chunks in document →").nth(1).click()
    check("document text shown", lambda: expect(page.get_by_text("Each colour is one chunk")).to_be_visible())
    page.locator("aside ol button").nth(2).click()
    check("chunk #2 selected with details", lambda: expect(page.get_by_text("Chunk #2")).to_be_visible())
    check("overlap with previous chunk reported", lambda: expect(page.get_by_text(re.compile(r"^\d+ chars$")).first).to_be_visible())
    page.screenshot(path=f"{OUT}/3-document.png")

    print("ask with RAG")
    page.get_by_role("button", name="Ask", exact=True).first.click()
    page.get_by_role("button", name="What does error E-17 mean and how do I fix it?").click()
    check("all 4 steps complete", lambda: expect(page.get_by_text(re.compile(r"^total "))).to_be_visible())
    check("vector preview shown", lambda: expect(page.get_by_text("768 numbers in total")).to_be_visible())
    check("retrieved hits listed", lambda: expect(page.locator("li").filter(has_text="kestrel-7-sensor-manual.md").first).to_be_visible())
    check("prompt shows numbered sources", lambda: expect(page.get_by_text(re.compile(r"^\[1\] \(source: ")).first).to_be_visible())
    answer = page.locator("section").filter(has_text="Generate the answer").locator("p.whitespace-pre-wrap")
    check("answer mentions distilled water", lambda: expect(answer).to_contain_text("distilled water"))
    chip = answer.locator("button").first
    check("citation chip rendered", lambda: expect(chip).to_be_visible())
    if chip.count():
        chip.hover()
        check("hovering citation highlights its chunk", lambda: expect(page.locator("li.ring-amber-200")).to_have_count(1))
    page.screenshot(path=f"{OUT}/4-ask.png", full_page=True)
    if chip.count():
        chip.click()
        check("clicking citation opens the chunk in its document", lambda: expect(page.get_by_text(re.compile(r"^Chunk #\d+$"))).to_be_visible())
        page.get_by_role("button", name="Ask", exact=True).first.click()

    print("ask without RAG")
    page.locator("[role=switch]:not([aria-label])").click()
    page.get_by_placeholder("Ask a question").fill("How many PTO days do I get after 6 years?")
    page.locator("form button", has_text="Ask").click()
    check("RAG-off banner", lambda: expect(page.get_by_text("RAG is off.")).to_be_visible())
    check("embed + retrieve marked skipped", lambda: expect(page.get_by_text("skipped", exact=True)).to_have_count(2))
    check("no-RAG answer finishes", lambda: expect(page.get_by_text(re.compile(r"^total "))).to_be_visible())
    page.screenshot(path=f"{OUT}/5-no-rag.png", full_page=True)
    page.locator("[role=switch]:not([aria-label])").click()

    print("stop mid-answer")
    # a question this vague clears no minimum score; keep every chunk so there is a long answer to stop
    page.locator("input[type=range]").nth(1).fill("0")
    page.get_by_placeholder("Ask a question").fill("Write a very long, detailed essay about every section of the handbook")
    page.locator("form button", has_text="Ask").click()
    page.get_by_text("Generate the answer").wait_for()
    time.sleep(1.0)
    page.get_by_role("button", name="Stop").click()
    check("stopped message", lambda: expect(page.get_by_text("Stopped by you.")).to_be_visible())
    check("Ask button back after stop", lambda: expect(page.locator("form button", has_text="Ask")).to_be_visible())
    page.locator("input[type=range]").nth(1).fill("0.55")

    print("upload a file")
    page.locator("input[type=file]:not(.sim *)").set_input_files(
        files=[{"name": "ui-test-note.md", "mimeType": "text/markdown", "buffer": b"# Note\n\nThe UI test password is MAGENTA-77.\n"}]
    )
    check("file queued", lambda: expect(page.get_by_text("ui-test-note.md")).to_be_visible())
    page.get_by_role("button", name=re.compile(r"^Ingest 1$")).click()
    check("uploaded doc in sidebar", lambda: expect(page.locator("aside li").filter(has_text="ui-test-note.md")).to_be_visible())
    page.get_by_role("button", name="Ask", exact=True).first.click()
    page.get_by_placeholder("Ask a question").fill("What is the UI test password?")
    page.locator("form button", has_text="Ask").click()
    check("answer uses uploaded doc", lambda: expect(page.locator("section").filter(has_text="Generate the answer").locator("p.whitespace-pre-wrap")).to_contain_text("MAGENTA-77"))

    print("validation + delete")
    page.locator("input[type=number]").nth(1).fill("900")
    check("invalid overlap warning", lambda: expect(page.get_by_text("0 ≤ overlap < chunk size")).to_be_visible())
    page.locator("input[type=number]").nth(1).fill("150")
    page.on("dialog", lambda d: d.accept())
    row = page.locator("aside li").filter(has_text="ui-test-note.md")
    row.hover()
    row.get_by_role("button", name="delete ui-test-note.md").click()
    check("uploaded doc deleted", lambda: expect(page.locator("aside li").filter(has_text="ui-test-note.md")).to_have_count(0))

    # ------------------------------------------------------------------ phase 4
    def set_range(loc, value):
        loc.evaluate(
            "(e, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, v);"
            " e.dispatchEvent(new Event('input', { bubbles: true })); }",
            str(value),
        )

    def tab(name):
        page.locator("nav").get_by_role("button", name=name, exact=True).click()

    MAP = page.locator("svg[aria-label='2D map of chunk embeddings']")

    print("phase 4: map inside the Ask view")
    tab("Ask")
    page.get_by_placeholder("Ask a question").fill("What does error E-17 mean?")
    page.locator("form button", has_text="Ask").click()
    check("map card appears after retrieval", lambda: expect(page.get_by_text("Where the question landed")).to_be_visible())
    check("map draws one dot per chunk (10)", lambda: expect(MAP.locator("circle[stroke='white']")).to_have_count(10))
    check("question star + rank labels drawn", lambda: (expect(MAP.locator("polygon")).to_have_count(1), expect(MAP.get_by_text("[1]")).to_be_visible()))
    check("retrieved chunks are linked to the star", lambda: (
        expect(MAP.locator("line[stroke='#f59e0b']").first).to_be_visible(),  # used
        expect(MAP.locator("line[stroke='#f59e0b'], line[stroke-dasharray]")).to_have_count(4),  # used + dropped (dashed)
    ))
    check("answer finishes", lambda: expect(page.get_by_text(re.compile(r"^total "))).to_be_visible())
    page.screenshot(path=f"{OUT}/6-ask-map.png", full_page=True)

    print("phase 4: similarity threshold")
    set_range(page.locator("input[type=range]").nth(1), 0.55)
    check("min-score label shows 0.55", lambda: expect(page.get_by_text("0.55", exact=True).first).to_be_visible())
    page.get_by_placeholder("Ask a question").fill("What is the capital of France?")
    page.locator("form button", has_text="Ask").click()
    check("off-topic: every chunk dropped, banner shown", lambda: expect(page.get_by_text("nothing is added to the prompt")).to_be_visible())
    check("dropped chunks are labelled", lambda: expect(page.get_by_text("dropped", exact=True).first).to_be_visible())
    check("dropped lines are dashed on the map", lambda: expect(MAP.locator("line[stroke-dasharray]").first).to_be_visible())
    check("model says it doesn't know", lambda: expect(page.locator("section").filter(has_text="Generate the answer").locator("p.whitespace-pre-wrap")).to_contain_text(re.compile("don't know", re.I)))
    page.screenshot(path=f"{OUT}/7-threshold.png", full_page=True)
    set_range(page.locator("input[type=range]").nth(1), 0)

    print("phase 4: compare tab")
    tab("Compare")
    page.get_by_role("button", name="How many PTO days do I get after 6 years?").click()
    check("both columns finish (2 stats footers)", lambda: expect(page.get_by_text(re.compile(r"tokens in$"))).to_have_count(2))
    right = page.locator("section").filter(has_text="With RAG").last
    left = page.locator("section").filter(has_text="Without RAG").last
    check("with-RAG column cites the handbook", lambda: expect(right).to_contain_text("glimmerfield-handbook.md"))
    check("with-RAG answer is grounded (27)", lambda: expect(right).to_contain_text(re.compile(r"27|23")))
    check("without-RAG column shows no retrieval", lambda: expect(left).to_contain_text("No retrieval"))
    page.screenshot(path=f"{OUT}/8-compare.png", full_page=True)

    print("phase 4: playground, retrieval")
    tab("Playground")
    sliders = page.locator("input[type=range]")
    check("min score starts at 0.55, like the Simulation", lambda: expect(sliders.nth(1)).to_have_value("0.55"))
    set_range(sliders.nth(1), 0)
    check("live retrieval shows 4 of 4", lambda: expect(page.get_by_text("4 of 4 reach the prompt")).to_be_visible())
    page.get_by_role("button", name="Pin as baseline").click()
    set_range(sliders.nth(1), 0.65)
    check("raising min score drops chunks live", lambda: expect(page.get_by_text(re.compile(r"^· [0-3] of 4 reach the prompt"))).to_be_visible())
    check("diff lists chunks that left the prompt", lambda: expect(page.get_by_text("Left the prompt")).to_be_visible())
    set_range(sliders.nth(1), 0.9)
    check("min score 0.9 leaves nothing", lambda: expect(page.get_by_text("0 of 4 reach the prompt")).to_be_visible())
    set_range(sliders.nth(1), 0)
    check("back to 4 of 4", lambda: expect(page.get_by_text("4 of 4 reach the prompt")).to_be_visible())
    page.get_by_role("button", name="Run the model with these settings").click()
    check("first run answered", lambda: expect(page.get_by_text("Previous run", exact=True).locator("xpath=..")).to_contain_text("Change a setting"))
    check("run 1 finished", lambda: expect(page.get_by_role("button", name="Run the model with these settings")).to_be_visible())
    set_range(sliders.nth(0), 2)
    page.get_by_role("button", name="Run the model with these settings").click()
    check("second run keeps the first as 'Previous run'", lambda: expect(page.get_by_text("Change a setting and run again")).to_have_count(0))
    check("run 2 finished", lambda: expect(page.get_by_role("button", name="Run the model with these settings")).to_be_visible())
    page.screenshot(path=f"{OUT}/9-playground.png", full_page=True)

    print("phase 4: playground, chunking")
    check("chunk preview computed", lambda: expect(page.get_by_text(re.compile(r"^\d+ chunks · avg \d+ chars · \d[\d,]* numbers to store"))).to_be_visible())
    first_doc = page.locator("select").input_value()
    page.get_by_role("button", name=re.compile("^Apply")).click()
    check("re-chunk completes", lambda: expect(page.get_by_text(re.compile(r"^Done\."))).to_be_visible())
    check("selector still on the same document", lambda: expect(page.locator("select")).to_have_value(first_doc))
    check("sidebar shows 13 chunks for it", lambda: expect(page.locator("aside li").filter(has_text=first_doc).first).to_contain_text("13 chunks"))
    set_range(page.locator("input[type=range]").nth(3), 800)
    set_range(page.locator("input[type=range]").nth(4), 150)
    page.get_by_role("button", name=re.compile("^Apply")).click()
    check("restored to 800/150 (5 chunks)", lambda: expect(page.locator("aside li").filter(has_text=first_doc).first).to_contain_text("5 chunks"))

    print("phase 4: map tab")
    tab("Map")
    check("map tab draws the map", lambda: expect(MAP.locator("circle[stroke='white']")).to_have_count(10))
    page.get_by_placeholder("Type a question").fill("How long does the battery last?")
    page.get_by_role("button", name="Place").click()
    check("question star appears", lambda: expect(MAP.locator("polygon")).to_have_count(1))
    check("live retrieval lines drawn", lambda: expect(MAP.locator("line[stroke='#f59e0b']").first).to_be_visible())
    MAP.locator("circle[stroke='white']").first.hover()
    check("hover shows the chunk text", lambda: expect(page.get_by_text(re.compile(r"· chunk \d+")).first).to_be_visible())
    page.screenshot(path=f"{OUT}/10-map.png", full_page=True)
    MAP.locator("circle[stroke='white']").first.click()
    check("clicking a dot opens its document", lambda: expect(page.get_by_text("Each colour is one chunk")).to_be_visible())

    # ------------------------------------------------------------------ phase 5
    print("phase 5: search strategies in the Ask view")
    tab("Ask")
    page.get_by_role("button", name="Hybrid", exact=True).click()
    check("hybrid selected", lambda: expect(page.get_by_role("button", name="Hybrid", exact=True)).to_have_attribute("aria-pressed", "true"))
    page.locator("[aria-label=rerank]").click()
    page.get_by_placeholder("Ask a question").fill("What does error E-17 mean?")
    page.locator("form button", has_text="Ask").click()
    check("answer finishes", lambda: expect(page.get_by_text(re.compile(r"^total "))).to_be_visible())
    check("retrieve card names the strategy + timings", lambda: expect(page.get_by_text(re.compile(r"Hybrid \+ rerank · .*rerank \d+ ms")).first).to_be_visible())
    check("hits show vector + keyword ranks", lambda: (expect(page.get_by_text(re.compile(r"^vec #\d+$")).first).to_be_visible(), expect(page.get_by_text(re.compile(r"^kw #\d+$")).first).to_be_visible()))
    check("hits show fusion + rerank scores", lambda: (expect(page.get_by_text(re.compile(r"^rrf 0\.")).first).to_be_visible(), expect(page.get_by_text(re.compile(r"^rerank -?\d")).first).to_be_visible()))
    # a 3B model words its answer differently from run to run: accept either key phrase of the right answer
    check("answer is grounded in the right chunk", lambda: expect(page.locator("section").filter(has_text="Generate the answer").locator("p.whitespace-pre-wrap")).to_contain_text(re.compile("distilled water|prongs", re.I)))
    page.screenshot(path=f"{OUT}/11-hybrid-rerank.png", full_page=True)

    print("phase 5: evaluate tab")
    tab("Evaluate")
    check("starts with sample docs only", lambda: expect(page.get_by_text(re.compile(r"2 documents ingested"))).to_be_visible())
    page.get_by_role("button", name=re.compile("^Load evaluation documents")).click()
    check("8 documents and 34 questions runnable", lambda: expect(page.get_by_text(re.compile(r"8 documents ingested · \d+ questions · \d+ runnable"))).to_be_visible())
    check("run button states the plan", lambda: expect(page.get_by_role("button", name=re.compile(r"^Run 5 configurations on \d+ questions"))).to_be_visible())
    page.get_by_role("button", name=re.compile(r"^Run 5 configurations")).click()
    RES = page.locator("table[aria-label='evaluation results'] tbody tr")
    check("5 result rows appear", lambda: expect(RES).to_have_count(5))
    check("run finishes", lambda: expect(page.get_by_text(re.compile(r"finished in [\d.]+ s"))).to_be_visible())

    def hit1(name_re):
        cells = RES.filter(has_text=re.compile(name_re)).first.locator("td").all_inner_texts()
        return float(cells[2])

    def mrr(name_re):
        return float(RES.filter(has_text=re.compile(name_re)).first.locator("td").nth(5).inner_text())

    check("reranking improves hit@1 over plain vector", lambda: (_ for _ in ()).throw(AssertionError(f"{hit1('^Vector \\+ rerank')} <= {hit1('^Vector ·')}")) if not hit1("^Vector \\+ rerank") > hit1("^Vector ·") else None)
    check("every MRR is between 0 and 1", lambda: all(0 < mrr(n) <= 1 for n in ("^Vector ·", "^Keyword", "^Hybrid ·", "^Vector \\+ rerank", "^Hybrid \\+ rerank")) or (_ for _ in ()).throw(AssertionError("bad MRR")))
    check("'what these numbers say' lists observations", lambda: (expect(page.get_by_text("What these numbers say")).to_be_visible(), expect(page.get_by_text(re.compile(r"^Reranking on the stored index"))).to_be_visible()))
    MATRIX = page.locator("table[aria-label='rank of the correct chunk per question and configuration']")
    check("question-by-question matrix drawn", lambda: expect(MATRIX.locator("tbody tr").first).to_be_visible())
    MATRIX.locator("tbody tr").first.locator("button").first.click()
    check("clicking a cell explains the question", lambda: expect(page.get_by_text(re.compile(r"The answer is in .* in a chunk containing"))).to_be_visible())
    page.screenshot(path=f"{OUT}/12-evaluate.png", full_page=True)

    print("phase 5: evaluate with another chunk size (temporary index)")
    page.get_by_label("400 / 80").check()
    check("plan grows to 10 configurations", lambda: expect(page.get_by_role("button", name=re.compile(r"^Run 10 configurations"))).to_be_visible())
    page.get_by_role("button", name=re.compile(r"^Run 10 configurations")).click()
    check("10 result rows appear", lambda: expect(RES).to_have_count(10))
    check("rows for the 400/80 chunking present", lambda: expect(RES.filter(has_text="400/80 chars")).to_have_count(5))
    check("smaller chunks mean more chunks in the index", lambda: expect(RES.filter(has_text="400/80 chars").first.locator("td").nth(1)).not_to_have_text(RES.filter(has_text="stored index").first.locator("td").nth(1).inner_text()))
    check("the second run finishes", lambda: expect(page.get_by_role("button", name=re.compile(r"^Run 10"))).to_be_visible())
    check("the sidebar documents were not touched (still 8, default chunks)", lambda: expect(page.get_by_text("Documents · 8")).to_be_visible())

    print("phase 5: add and remove your own question")
    page.get_by_placeholder("Question", exact=True).fill("What is the VPN called?")
    page.get_by_placeholder("exact text of the answer").fill("this text is not in the handbook")
    page.get_by_role("button", name="Add", exact=True).click()
    check("a snippet that isn't in the document is rejected", lambda: expect(page.get_by_text("does not appear in that document")).to_be_visible())
    page.get_by_placeholder("exact text of the answer").fill("Lantern")
    page.get_by_label("document that answers the question").select_option("glimmerfield-handbook.md")
    page.get_by_role("button", name="Add", exact=True).click()
    check("a valid question is added", lambda: expect(page.get_by_text(re.compile(r"^\d+ documents ingested · 35 questions"))).to_be_visible())
    page.get_by_text(re.compile(r"^Show the \d+ questions")).click()
    check("it is marked as yours", lambda: expect(page.locator("li").filter(has_text="What is the VPN called?").get_by_text("yours")).to_be_visible())
    page.locator("li").filter(has_text="What is the VPN called?").get_by_role("button", name=re.compile("^delete question")).click()
    check("and can be deleted", lambda: expect(page.get_by_text(re.compile(r"^\d+ documents ingested · 34 questions"))).to_be_visible())

    print("phase 5: playground and compare accept the new settings")
    tab("Playground")
    page.get_by_role("button", name="Keyword", exact=True).click()
    check("playground retrieval updates live for keyword search", lambda: expect(page.get_by_text(re.compile(r"^· \d+ of 4 reach the prompt \d* ?"))).to_be_visible())
    check("keyword rank chips appear", lambda: expect(page.get_by_text(re.compile(r"^kw #1$")).first).to_be_visible())
    tab("Compare")
    page.get_by_role("button", name="Hybrid", exact=True).click()
    page.get_by_role("button", name="How many PTO days do I get after 6 years?").click()
    check("compare with hybrid finishes", lambda: expect(page.get_by_text(re.compile(r"tokens in$"))).to_have_count(2))

    browser.close()

api_post("/api/reset")
api_post("/api/ingest/samples")  # leave the sample documents behind
# the "snippet isn't in the document" check above deliberately provokes exactly one HTTP 422, which Chromium logs as a console error
expected_422 = [e for e in console_errors if "status of 422" in e][:1]
console_errors = [e for e in console_errors if e not in expected_422]
print("\nconsole errors:", console_errors or "none")
failed = [r for r in results if not r[0]]
print(f"{len(results) - len(failed)}/{len(results)} passed")
sys.exit(1 if failed or console_errors else 0)
