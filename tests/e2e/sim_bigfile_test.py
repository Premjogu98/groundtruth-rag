"""Browser test: the Simulation with a ~1 MB upload and the Vector / Hybrid search switch.

A real Chromium uploads the large plain-text register made by tests/bigdoc/make_doc.py, steps
through the indexing phase, then asks an incident-code question with Hybrid search (which finds
exact codes) and checks the answer carries the right extension number.

    docker run --rm --network host -v $PWD/tests/e2e:/e2e -v $PWD/tests/e2e/screenshots:/out \
        -v $PWD/data/bigtest:/files -v $PWD/tests/bigdoc:/bigdoc groundtruth-e2e python /e2e/sim_bigfile_test.py
"""
import json
import urllib.request
import re
import sys
import time

from playwright.sync_api import expect, sync_playwright

URL = "http://localhost:5173"
OUT = "/out"
FILE = "/files/meridian-valley-railway-complete-register.txt"
KEY = "/bigdoc/questions-register-txt.json"
results, console_errors = [], []


def check(name, fn):
    try:
        fn()
        results.append((True, name, ""))
        print(f"  PASS  {name}", flush=True)
    except Exception as e:  # noqa: BLE001 - report every failure and keep going
        msg = str(e).splitlines()[0][:200]
        results.append((False, name, msg))
        print(f"  FAIL  {name}: {msg}", flush=True)


q = next(x for x in json.load(open(KEY, encoding="utf-8")) if x["category"] == "incident")

with sync_playwright() as p:
    page = p.chromium.launch().new_page(viewport={"width": 1440, "height": 900})
    page.on("console", lambda m: m.type == "error" and console_errors.append(m.text))
    page.on("pageerror", lambda e: console_errors.append(f"pageerror: {e}"))
    expect.set_options(timeout=120_000)
    sim = page.locator(".sim")
    data = sim.locator(".panel__data")
    title = sim.locator(".panel h1")
    nxt = sim.get_by_role("button", name=re.compile(r"^(Next|Ask a question) →$"))
    page.goto(URL)
    page.evaluate("localStorage.removeItem('groundtruth-rag:sim-strategy'); localStorage.setItem('groundtruth-rag:sim-tab', 'data')")
    page.reload()

    print("upload a ~1 MB text file")
    t0 = time.perf_counter()
    sim.locator("input[type=file]").set_input_files(FILE)
    check("large upload is ingested", lambda: expect(data).to_contain_text("ready, press Next"))
    print(f"        ingest took {time.perf_counter() - t0:.1f}s")
    check("over a thousand chunks", lambda: expect(data).to_contain_text(re.compile(r"✓ \d{1},?\d{3} chunks")))

    print("step through indexing")
    for _ in range(5):
        nxt.click()
        page.wait_for_timeout(600)
    check("reached 6 Ask", lambda: expect(sim.locator(".searchmode")).to_be_visible())
    check("Hybrid is the default", lambda: expect(sim.get_by_role("button", name="Hybrid", exact=True)).to_have_attribute("aria-pressed", "true"))
    sim.get_by_role("button", name="Vector", exact=True).click()
    check("switch to Vector", lambda: expect(sim.get_by_role("button", name="Vector", exact=True)).to_have_attribute("aria-pressed", "true"))
    sim.get_by_role("button", name="Hybrid", exact=True).click()
    check("switch back to Hybrid", lambda: expect(sim.get_by_role("button", name="Hybrid", exact=True)).to_have_attribute("aria-pressed", "true"))
    page.screenshot(path=f"{OUT}/sim-big-ask.png")

    print(f"ask: {q['question']}")
    sim.locator("input[aria-label='Your question']").fill(q["question"])
    sim.get_by_role("button", name="Ask", exact=True).click()
    check("asking jumps to 7 Embed Q", lambda: expect(title).to_have_text("The question gets a fingerprint too"))
    nxt.click()
    check("8 Search says Hybrid search", lambda: expect(sim.locator(".caption")).to_contain_text("Hybrid search"))
    for _ in range(3):
        nxt.click()
        page.wait_for_timeout(400)
    check(f"answer has extension {q['answer'][0]}", lambda: expect(sim.locator(".bubble").last).to_contain_text(q["answer"][0]))
    page.wait_for_timeout(1500)
    page.screenshot(path=f"{OUT}/sim-big-answer.png")
    check("no console errors", lambda: (_ for _ in ()).throw(AssertionError(console_errors[0])) if console_errors else None)

# clean up: leave the database as we found it, so other tests' results aren't affected
for d in json.load(urllib.request.urlopen("http://localhost:8000/api/documents")):
    if d["name"] == FILE.rsplit("/", 1)[-1]:
        urllib.request.urlopen(urllib.request.Request(f"http://localhost:8000/api/documents/{d['id']}", method="DELETE"))

passed = sum(ok for ok, _, _ in results)
print(f"\n{passed}/{len(results)} passed")
sys.exit(0 if passed == len(results) else 1)
