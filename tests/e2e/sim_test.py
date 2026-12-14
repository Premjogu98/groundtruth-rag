"""End-to-end test of the Simulation tab: a real Chromium uploads a document, steps through
all 11 stages and asks questions, against the real backend (Ollama, pgvector, the LLM)."""
import re
import sys

from playwright.sync_api import expect, sync_playwright

URL = "http://localhost:5173"
OUT = "/out"
SAMPLE = "aurora-cloud-employee-handbook.md"
results, console_errors = [], []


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
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    page.on("console", lambda m: m.type == "error" and console_errors.append(m.text))
    page.on("pageerror", lambda e: console_errors.append(f"pageerror: {e}"))
    expect.set_options(timeout=60_000)

    sim = page.locator(".sim")
    data = sim.locator(".panel__data")
    title = sim.locator(".panel h1")
    nxt = sim.get_by_role("button", name=re.compile(r"^(Next|Ask a question) →$"))

    def step(n: int):
        """Go to step n (1-based) with the pill in the top bar."""
        sim.locator(".steps__pill").nth(n - 1).click()
        expect(sim.locator(".panel__kicker").first).to_contain_text(f"Step {n} of 11")

    print("landing")
    page.goto(URL)
    # the checks read the Data view (steps that need you to act still open on Explain)
    page.evaluate("localStorage.setItem('groundtruth-rag:sim-tab', 'data')")
    page.reload()
    check("simulation is the landing tab", lambda: expect(title).to_have_text("You give the system a document"))
    check("later steps are locked before a document exists", lambda: expect(sim.locator(".steps__pill").nth(1)).to_be_disabled())
    check("sample documents are offered", lambda: expect(sim.get_by_role("button", name=SAMPLE)).to_be_visible())

    print("upload validation")
    sim.locator("input[type=file]").set_input_files({"name": "notes.docx", "mimeType": "application/octet-stream", "buffer": b"x"})
    check("unsupported file type is rejected", lambda: expect(sim.locator(".err")).to_contain_text("Please use one of"))

    print("phase 1: ingest the sample")
    sim.get_by_role("button", name=SAMPLE).click()
    check("ingest finishes and reports ready", lambda: expect(data).to_contain_text("ready, press Next"))
    check("chunks were counted", lambda: expect(data).to_contain_text(re.compile(r"✓ \d+ chunks")))
    check("document was stored", lambda: expect(data).to_contain_text(re.compile(r"document #\d+")))
    page.screenshot(path=f"{OUT}/sim-1-upload.png")

    print("read the whole document")
    sim.get_by_role("button", name="Click to read the whole document").click()
    reader = page.get_by_role("dialog")
    check("clicking the paper opens the reader", lambda: expect(reader).to_be_visible())
    check("reader shows the full text, end included", lambda: (expect(reader).to_contain_text("Aurora Cloud Employee Handbook"), expect(reader).to_contain_text("Handbook version 4.2")))
    page.wait_for_timeout(900)
    page.screenshot(path=f"{OUT}/sim-1b-reader.png")
    reader.get_by_role("button", name="Close document").click()
    check("× closes the reader", lambda: expect(reader).to_have_count(0))
    sim.get_by_role("button", name="Click to read the whole document").click()
    check("it opens again", lambda: expect(reader).to_be_visible())
    page.keyboard.press("Escape")
    check("Escape closes it", lambda: expect(reader).to_have_count(0))

    nxt.click()
    check("2 Read shows the parsed text", lambda: expect(data.locator(".raw")).to_contain_text("Aurora Cloud Employee Handbook"))
    nxt.click()
    check("3 Chunk lists the chunks", lambda: expect(data.locator(".row").first).to_be_visible())
    check("3 Chunk draws chunk cards in 3D", lambda: expect(sim.locator(".world3d")).not_to_have_attribute("data-tiles", "0"))
    nxt.click()
    check("4 Embed shows the model and 768 dimensions", lambda: (expect(data).to_contain_text("nomic-embed-text"), expect(data).to_contain_text("768")))
    check("4 Embed shows real vector numbers", lambda: expect(data.locator(".vec").first).to_contain_text("more]"))
    nxt.click()
    check("5 Store is ready for questions", lambda: expect(data).to_contain_text("ready for questions"))
    page.wait_for_timeout(1600)
    page.screenshot(path=f"{OUT}/sim-5-store.png")

    print("phase 2: a question the document answers")
    nxt.click()
    check("6 Ask offers sample questions", lambda: expect(sim.get_by_role("button", name="What is the hotel limit in London?")).to_be_visible())
    sim.get_by_role("button", name="What is the hotel limit in London?").click()
    check("asking jumps to 7 Embed Q", lambda: expect(title).to_have_text("The question gets a fingerprint too"))
    check("7 Embed Q shows the query prefix", lambda: expect(data).to_contain_text("search_query:"))
    nxt.click()
    check("8 Search lists kept chunks", lambda: expect(data.locator(".row.is-hit").first).to_be_visible())
    check("8 Search draws beams to the hits", lambda: expect(sim.locator(".world3d")).not_to_have_attribute("data-beams", "0"))
    page.wait_for_timeout(2200)
    page.screenshot(path=f"{OUT}/sim-8-search.png")
    nxt.click()
    check("9 Augment shows the exact system prompt", lambda: expect(data).to_contain_text("answers questions using ONLY the provided context"))
    nxt.click()
    check("10 Generate shows model stats", lambda: expect(data).to_contain_text("tokens/s"))
    nxt.click()
    check("11 Answer contains the real figure", lambda: expect(data.locator(".answer")).to_contain_text("260"))
    check("11 Answer has a citation chip", lambda: expect(data.locator(".cite").first).to_be_visible())
    check("11 Answer lists its source", lambda: expect(data).to_contain_text(SAMPLE))
    check("phone shows the answer", lambda: expect(sim.locator(".phone .bubble--bot")).to_contain_text("260"))
    page.wait_for_timeout(1600)
    page.screenshot(path=f"{OUT}/sim-11-answer.png")

    print("phase 2: a question the document can't answer")
    sim.get_by_role("button", name="Ask another question").click()
    check("back on 6 Ask", lambda: expect(title).to_have_text("Someone asks a question"))
    sim.get_by_role("textbox", name="Your question").fill("What is the capital of France?")
    sim.get_by_role("button", name="Ask", exact=True).click()
    step(8)
    check("off-topic chunks are dropped", lambda: expect(data).to_contain_text("0 of 4 scored at least"))
    step(11)
    check("model says it doesn't know", lambda: expect(data.locator(".answer")).to_contain_text(re.compile(r"don.?t know", re.I)))
    check("refusal is explained", lambda: expect(data.locator(".pill.warn")).to_be_visible())

    print("keyboard")
    page.keyboard.press("ArrowLeft")
    check("← goes back a step", lambda: expect(title).to_have_text("The language model writes the answer"))

    check("no console errors", lambda: (_ for _ in ()).throw(AssertionError(console_errors[0])) if console_errors else None)
    browser.close()

failures = [r for r in results if not r[0]]
print(f"\n{len(results) - len(failures)}/{len(results)} passed")
sys.exit(1 if failures else 0)
