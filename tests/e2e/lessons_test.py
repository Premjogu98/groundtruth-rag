"""Browser test: solve every guided lesson in the Simulation the way a learner would.

For each lesson: the starting run shows the problem (no goal is met yet), the solution from the
hint meets the goals, a wrong quiz answer explains itself, and the right one completes the lesson.
Also checks that lessons give back your own settings, mode and chunking afterwards.

Goals depend only on retrieval, so nothing here relies on the LLM's wording.

    docker run --rm --network host -v $PWD/tests/e2e:/e2e -v $PWD/tests/e2e/screenshots:/out \
        groundtruth-e2e python /e2e/lessons_test.py
"""
import json
import re
import sys
import urllib.request

from playwright.sync_api import expect, sync_playwright

URL = "http://localhost:5173"
API = "http://localhost:8000"
OUT = "/out"
DOCS = ("aurora-cloud-employee-handbook.md", "meridian-valley-railway-operations-manual.md")
results, console_errors, asks = [], [], []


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


def documents():
    return json.load(urllib.request.urlopen(f"{API}/api/documents"))


def delete_docs():
    for d in documents():
        if d["name"] in DOCS:
            urllib.request.urlopen(urllib.request.Request(f"{API}/api/documents/{d['id']}", method="DELETE"))


with sync_playwright() as p:
    page = p.chromium.launch().new_page(viewport={"width": 1366, "height": 768})
    page.on("console", lambda m: m.type == "error" and console_errors.append(m.text))
    page.on("pageerror", lambda e: console_errors.append(f"pageerror: {e}"))
    page.on("request", lambda r: r.url.endswith("/api/ask") and asks.append(json.loads(r.post_data or "{}")))
    expect.set_options(timeout=120_000)
    page.goto(URL)
    page.evaluate("localStorage.clear()")
    page.reload()

    sim = page.locator(".sim")
    dev = sim.locator(".dev")
    card = sim.locator(".lesson")
    goals = card.locator(".lesson__goals li")
    met = card.locator(".lesson__goals li.is-met")
    quiz = card.locator(".lesson__quiz")
    status = card.locator(".lesson__status")

    def set_range(label, value):
        dev.get_by_label(label, exact=True).evaluate(
            "(e, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, v);"
            " e.dispatchEvent(new Event('input', { bubbles: true })); }",
            str(value),
        )

    def ready(title):
        """The setup run finished and no goal is met by it."""
        check(f"{title}: sets up its starting run", lambda: (expect(card).to_contain_text(title), expect(goals.first).to_be_visible(), expect(status).not_to_contain_text("running")))
        check(f"{title}: not solved by the starting run", lambda: ok(met.count() == 0 and quiz.count() == 0, f"{met.count()} goals met"))
        page.screenshot(path=f"{OUT}/lesson-{title.split()[0].lower()}.png")

    def run(button="Run with my settings"):
        card.get_by_role("button", name=button).click()

    def control():
        card.locator(".lesson__actions button").first.click()

    def finish(title, wrong, right):
        check(f"{title}: every goal met, question appears", lambda: (expect(quiz).to_be_visible(), ok(met.count() == goals.count())))
        quiz.get_by_role("button", name=wrong).click()
        check(f"{title}: a wrong answer says why and lets you retry", lambda: (expect(quiz).to_contain_text("Not quite."), expect(quiz.get_by_role("button", name=right)).to_be_enabled()))
        quiz.get_by_role("button", name=right).click()
        check(f"{title}: the right answer completes it", lambda: (expect(quiz).to_contain_text("Right."), expect(card).to_contain_text("Remember:")))

    print("lesson list")
    expect(sim.locator(".lessonsbtn")).to_contain_text("0/6")
    sim.locator(".lessonsbtn").click()
    items = page.locator(".devmodal .lesson__item")
    check("lists six lessons, the first marked as the start", lambda: (expect(items).to_have_count(6), expect(items.first).to_contain_text("Start here")))
    page.screenshot(path=f"{OUT}/lessons-menu.png")
    items.first.click()
    check("a lesson turns on Advanced mode", lambda: expect(page.get_by_role("group", name="Learning mode").get_by_role("button", name="Advanced")).to_have_attribute("aria-pressed", "true"))

    print("1 search by meaning")
    ready("Search by meaning")
    check("starts on vector search", lambda: ok(asks[-1]["strategy"] == "vector", str(asks[-1])))
    control()
    ask_box = sim.get_by_label("Your question")
    ask_box.fill("What is the nightly hotel limit in London?")
    sim.locator("form.ask button").click()
    check("using the forbidden words doesn't count", lambda: (expect(status).to_contain_text("ranked 1"), ok(met.count() == 0)))
    control()
    ask_box.fill("How expensive can my room be on a trip to London?")
    sim.locator("form.ask button").click()
    finish("Search by meaning", "list of synonyms", "similar meaning gets similar numbers")
    check("progress is saved", lambda: expect(sim.locator(".lessonsbtn")).to_contain_text("1/6"))
    page.screenshot(path=f"{OUT}/lesson-done.png")

    print("2 exact codes")
    card.get_by_role("button", name="Next lesson").click()
    ready("When meaning is not enough")
    control()
    dev.get_by_role("button", name="Hybrid", exact=True).click()
    run()
    finish("When meaning is not enough", "Vector only", "run both and merge")

    print("3 chunk size")
    card.get_by_role("button", name="Next lesson").click()
    ready("Chunks that are too big")
    check("says the chunk was dropped", lambda: expect(status).to_contain_text("so it was dropped"))
    control()
    set_range("Chunk size", 600)
    run()
    finish("Chunks that are too big", "cannot read 3,000", "covers hotels, flights")

    print("4 top-k and rerank")
    card.get_by_role("button", name="Next lesson").click()
    ready("Top-k and reranking")
    control()
    set_range("Top-k", 2)
    run()
    check("top-k 2 meets the first goal only", lambda: (expect(met).to_have_count(1), ok(quiz.count() == 0)))
    expect(status).not_to_contain_text("running")
    control()
    set_range("Top-k", 1)
    dev.get_by_role("checkbox", name=re.compile("Rerank")).check()
    run()
    finish("Top-k and reranking", "searches more documents", "reads the question and each chunk together")

    print("5 minimum score")
    card.get_by_role("button", name="Next lesson").click()
    ready("Knowing when to stay silent")
    control()
    set_range("Minimum score", 0.75)
    run(re.compile("France"))
    expect(met).to_have_count(1)
    expect(status).not_to_contain_text("running")
    run(re.compile("hotel"))
    check("too high a minimum loses the hotel chunk", lambda: (expect(status).to_contain_text("0 of 4"), ok(met.count() == 1)))
    control()
    set_range("Minimum score", 0.6)
    run(re.compile("France"))
    check("the France question gets no chunks", lambda: expect(status).to_contain_text(re.compile("France.*0.60.*0 of 4")))
    run(re.compile("hotel"))
    finish("Knowing when to stay silent", "Keep it", "Measure again")

    print("6 context")
    card.get_by_role("button", name="Next lesson").click()
    ready("Less context, same answer")
    control()
    set_range("Top-k", 1)
    run()
    finish("Less context, same answer", "None, more context", "buries the one sentence")
    check("the last lesson has no next", lambda: expect(card.get_by_role("button", name="Next lesson")).to_have_count(0))

    print("leaving")
    card.get_by_role("button", name="Finish").click()
    check("card closes, 6/6", lambda: (expect(card).to_have_count(0), expect(sim.locator(".lessonsbtn")).to_contain_text("6/6")))
    check("back to Beginner mode", lambda: expect(page.get_by_role("group", name="Learning mode").get_by_role("button", name="Beginner")).to_have_attribute("aria-pressed", "true"))
    saved = page.evaluate("JSON.parse(localStorage.getItem('groundtruth-rag:sim-settings'))")
    check("settings restored", lambda: ok(saved["topK"] == 4 and saved["minScore"] == 0.55 and saved["chunkSize"] == 800 and saved["docFilter"] == [], str(saved)))
    check("the document is re-chunked to your settings", lambda: (expect(sim.locator(".panel__kicker").first).to_contain_text("Step 3"), expect(sim.locator(".panel .btn--primary", has_text="Next")).to_be_enabled()))
    n = next(d["chunks"] for d in documents() if d["name"] == DOCS[1])
    check("stored with 800-character chunks again", lambda: ok(n > 15, f"{n} chunks"))

    print("refresh and exit in the middle of a lesson")
    sim.locator(".lessonsbtn").click()
    check("finished lessons are ticked", lambda: expect(page.locator(".devmodal .lesson__item.is-done")).to_have_count(6))
    items.nth(3).click()
    expect(status).to_contain_text("Top-k 1")
    page.reload()
    check("refresh gives the settings and mode back", lambda: (
        expect(page.get_by_role("group", name="Learning mode").get_by_role("button", name="Beginner")).to_have_attribute("aria-pressed", "true"),
        ok(page.evaluate("JSON.parse(localStorage.getItem('groundtruth-rag:sim-settings')).topK") == 4),
    ))
    check("progress survives a refresh", lambda: expect(sim.locator(".lessonsbtn")).to_contain_text("6/6"))
    sim.locator(".lessonsbtn").click()
    items.nth(1).click()
    card.get_by_role("button", name="Exit lesson").click()
    page.wait_for_timeout(4000)
    check("exiting during setup stops it", lambda: (expect(card).to_have_count(0), ok(page.evaluate("localStorage.getItem('groundtruth-rag:lesson-before')") is None)))

    print("phone")
    page.set_viewport_size({"width": 375, "height": 812})
    page.reload()
    sim.locator(".lessonsbtn").click()
    items.nth(1).click()
    expect(goals.first).to_be_visible()
    page.wait_for_timeout(500)
    page.screenshot(path=f"{OUT}/lesson-phone.png")
    check("no sideways scrolling on a phone", lambda: ok(page.evaluate("document.documentElement.scrollWidth") <= 375))
    edge = lambda loc: (lambda b: b["x"] + b["width"])(loc.bounding_box())  # noqa: E731
    check("the panel fits the phone's width", lambda: ok(max(edge(card), edge(sim.locator(".controls"))) <= 375, f"{edge(card)}"))
    check("tab names are not cut off", lambda: ok(page.evaluate("[...document.querySelectorAll('header nav button')].every(b => b.scrollWidth <= b.clientWidth)")))
    card.get_by_role("button", name="Exit lesson").click()

    check("no console errors", lambda: ok(not console_errors, str(console_errors[:3])))

delete_docs()
passed = sum(r[0] for r in results)
print(f"\n{passed}/{len(results)} passed")
sys.exit(passed != len(results))
