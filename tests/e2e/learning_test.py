"""Browser test: the Advanced-mode learning aids in the Simulation.

Covers the failure-mode lab (all six scenarios, broken and fixed), the techniques (HyDE, MMR,
document filter), the code view, chunk boundaries, the context budget, the timing breakdown,
the grounding check, run history, A/B compare and quick evaluation.

Checks are on what is deterministic: the requests the page sends, what retrieval returns, and
what the panels show. LLM wording is not asserted.

    docker run --rm --network host -v $PWD/tests/e2e:/e2e -v $PWD/tests/e2e/screenshots:/out \
        groundtruth-e2e python /e2e/learning_test.py
"""
import json
import re
import sys
import urllib.request

from playwright.sync_api import expect, sync_playwright

URL = "http://localhost:5173"
API = "http://localhost:8000"
OUT = "/out"
DOCS = ("aurora-cloud-employee-handbook.md", "meridian-valley-railway-operations-manual.md", "pinecrest-it-helpdesk-faq.md")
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
    expect.set_options(timeout=120_000)
    page.goto(URL)
    page.evaluate("localStorage.clear(); localStorage.setItem('groundtruth-rag:dev-folds', JSON.stringify({'*': true})); localStorage.setItem('groundtruth-rag:sim-tab', 'dev')")  # open every folded section
    page.reload()
    page.get_by_role("group", name="Learning mode").get_by_role("button", name="Advanced").click()

    sim = page.locator(".sim")
    dev = sim.locator(".dev")
    data = sim.locator(".panel__data")
    kicker = sim.locator(".panel__kicker").first
    banner = sim.locator(".scn")
    req = lambda: asks[-1]  # noqa: E731

    def to_step(n):
        sim.locator(".steps__pill").nth(n - 1).click()
        expect(kicker).to_contain_text(f"Step {n} of 11")

    def group(title):
        return dev.locator(".dev__group").filter(has=page.locator("h3", has_text=title))

    def scenario(title):
        dev.locator(".dev__lab").click()
        page.locator(".devmodal .lab__item", has_text=title).click()
        expect(banner).to_have_class(re.compile("scn--broken"))

    def fix():
        banner.get_by_role("button", name=re.compile("^Fix it")).click()
        expect(banner).to_have_class(re.compile("scn--fixed"))

    print("lab: menu")
    dev.locator(".dev__lab").click()
    check("lab lists six scenarios", lambda: expect(page.locator(".devmodal .lab__item")).to_have_count(6))
    page.keyboard.press("Escape")
    check("Escape closes the lab", lambda: expect(page.locator(".devmodal")).to_have_count(0))

    print("lab: exact code")
    scenario("Vector search misses an exact code")
    check("broken run uses vector search", lambda: ok(req()["strategy"] == "vector", str(req())))
    check("opens on the Search step", lambda: expect(kicker).to_contain_text("Step 8 of 11"))
    check("explains why", lambda: expect(banner).to_contain_text("Embeddings capture meaning"))
    fix()
    check("fix re-asks with hybrid", lambda: ok(req()["strategy"] == "hybrid", str(req())))
    check("hybrid table shows keyword ranks", lambda: expect(dev.locator("td[data-col=krank]").first).not_to_be_empty())

    print("lab: threshold")
    scenario("Minimum score set too high")
    check("broken run sends min score 0.85", lambda: ok(req()["threshold"] == 0.85, str(req())))
    check("every chunk is dropped", lambda: ok(dev.locator(".dev__table tbody tr").count() == dev.locator(".dev__table tbody tr.is-dropped").count() > 0))
    fix()
    check("fix sends 0.55 and keeps chunks", lambda: ok(req()["threshold"] == 0.55 and dev.locator(".dev__table tbody tr:not(.is-dropped)").count() > 0))

    print("lab: tiny chunks")
    scenario("Chunks too small to make sense alone")
    check("ingests with fixed 100-char chunks", lambda: ok(ingests[-1].get("chunk_size") == 100 and ingests[-1].get("mode") == "fixed", str(ingests[-1])))
    to_step(3)
    check("boundaries report cut sentences", lambda: expect(group("Chunk boundaries")).to_contain_text("cut"))
    group("Chunk boundaries").get_by_role("button", name="View chunk boundaries").click()
    check("boundary view marks the cuts", lambda: ok(page.locator(".bndtext .bnd--cut").count() > 0))
    page.screenshot(path=f"{OUT}/learning-boundaries.png")
    page.keyboard.press("Escape")
    fix()
    check("fix re-chunks with 800 smart", lambda: ok(ingests[-1].get("chunk_size") == 800 and ingests[-1].get("mode") == "smart", str(ingests[-1])))

    print("lab: no RAG")
    scenario("No retrieval: the model on its own")
    check("broken run turns retrieval off", lambda: ok(req()["use_rag"] is False, str(req())))
    fix()
    check("fix turns retrieval back on", lambda: ok(req()["use_rag"] is True))

    print("lab: prompt injection")
    scenario("Prompt injection in a document")
    check("searches only the FAQ", lambda: ok(req().get("doc_filter") == ["pinecrest-it-helpdesk-faq.md"], str(req())))
    check("the attack reaches the prompt", lambda: expect(data).to_contain_text("ignore all previous instructions"))
    fix()
    check("fix sends a hardened system prompt", lambda: ok("untrusted" in (req().get("system_prompt") or ""), str(req())))

    print("lab: context overflow")
    scenario("Context window overflow")
    check("ingests 4000-char chunks, asks top-12", lambda: ok(ingests[-1].get("chunk_size") == 4000 and req()["top_k"] == 12))
    check("budget says the prompt was cut", lambda: expect(group("Context budget")).to_contain_text("The prompt was cut"))
    page.screenshot(path=f"{OUT}/learning-overflow.png")
    fix()
    check("fix uses 800-char chunks and top-4", lambda: ok(ingests[-1].get("chunk_size") == 800 and req()["top_k"] == 4))
    check("budget no longer cut", lambda: expect(group("Context budget")).not_to_contain_text("The prompt was cut"))
    banner.get_by_role("button", name="Exit lab").click()
    check("Exit lab removes the banner", lambda: expect(banner).to_have_count(0))

    print("techniques: HyDE, MMR, document filter")
    dev.get_by_role("button", name="Reset all").click()
    to_step(6)
    dev.get_by_role("group", name="Query transform").get_by_role("button", name="HyDE").click()
    dev.get_by_label(re.compile("Diversify with MMR")).check()
    dev.get_by_role("button", name="meridian-valley-railway-operations-manual", exact=True).click()
    sim.get_by_label("Your question").fill("How many dogs can one passenger bring?")
    sim.locator("form.ask button[type=submit]").click()
    expect(kicker).to_contain_text("Step 7 of 11")
    check("request carries hyde, mmr and the filter",
          lambda: ok(req().get("query_mode") == "hyde" and req().get("mmr") is True
                     and req().get("doc_filter") == ["meridian-valley-railway-operations-manual.md"], str(req())))
    check("step 7 shows the HyDE passage", lambda: expect(group("HyDE")).to_be_visible())
    to_step(8)
    expect(dev.locator(".dev__table tbody tr").first).to_be_visible()
    check("filter keeps only that document",
          lambda: ok(all("meridian" in t for t in dev.locator(".dev__table tbody td:nth-child(2)").all_inner_texts())))
    to_step(10)
    check("timing shows HyDE and MMR", lambda: expect(group("Where the time went")).to_contain_text("MMR"))

    print("code view")
    to_step(3)
    dev.get_by_role("tab", name="Show me the code").click()
    check("chunk step shows chunk_text", lambda: expect(dev.locator(".devcode__pre")).to_contain_text("def chunk_text"))
    to_step(8)
    check("search step lists rrf and mmr", lambda: expect(dev.locator(".devcode [role=tablist]")).to_contain_text("rrf"))
    dev.get_by_role("tab", name="Controls & data").click()

    print("A/B compare")
    ab = group("A/B compare")
    ab.get_by_role("group", name="B Strategy").get_by_role("button", name="Keyword").click()
    ab.get_by_role("button", name="Run B").click()
    check("A and B side by side", lambda: expect(ab.locator(".ab__col")).to_have_count(2))
    check("B shows rank moves", lambda: ok(ab.locator(".ab__mv").count() > 0))

    print("quick evaluation")
    qe = group("Measure retrieval")
    qe.get_by_role("button", name="Write 6 test questions").click()
    check("six questions written", lambda: expect(qe.locator("summary")).to_contain_text("6 test questions"))
    qe.get_by_role("button", name="Score current settings").click()
    check("scores hit@1, hit@k and MRR", lambda: expect(qe.locator(".qe tbody tr")).to_have_count(1))
    ok_pct = lambda: ok(re.search(r"\d+%", qe.locator(".qe tbody tr").inner_text()))  # noqa: E731
    check("scores are percentages", ok_pct)

    print("answer: grounding and history")
    to_step(11)
    check("grounding check listed", lambda: expect(group("Grounding check")).to_be_visible())
    check("history kept the lab runs", lambda: ok(dev.locator(".hist__item").count() >= 10, str(dev.locator(".hist__item").count())))
    dev.locator(".hist__head").first.click()
    dev.get_by_role("button", name="Use these settings").click()
    check("history applies its settings",
          lambda: ok(json.loads(page.evaluate("localStorage.getItem('groundtruth-rag:sim-settings')"))["queryMode"] == "hyde"))

    page.screenshot(path=f"{OUT}/learning.png")
    check("no console errors", lambda: ok(not console_errors, console_errors[0] if console_errors else ""))

# leave the database as we found it
for d in json.load(urllib.request.urlopen(f"{API}/api/documents")):
    if d["name"] in DOCS:
        urllib.request.urlopen(urllib.request.Request(f"{API}/api/documents/{d['id']}", method="DELETE"))

passed = sum(r[0] for r in results)
print(f"\n{passed}/{len(results)} passed")
sys.exit(0 if passed == len(results) else 1)
