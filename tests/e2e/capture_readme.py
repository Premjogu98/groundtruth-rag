"""Captures the README images (docs/images/) from the running app: screenshots and a walkthrough GIF.

Needs Pillow for the GIF, so it is installed on the fly in the throwaway test container:

    docker run --rm --network host -v "$PWD/tests/e2e:/e2e" -v "$PWD/docs/images:/img" groundtruth-e2e \
        sh -c "pip install -q pillow && python /e2e/capture_readme.py"
"""
import io
import json
import urllib.request

from PIL import Image
from playwright.sync_api import sync_playwright

URL = "http://localhost:5173"
API = "http://localhost:8000"
IMG = "/img"
SAMPLE = "aurora-cloud-employee-handbook.md"
QUESTION = "What is the hotel limit in London?"
GL = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"]

frames: list[Image.Image] = []


def grab(page, n: int, every: int = 220):
    """Add n GIF frames, one every `every` ms."""
    for _ in range(n):
        im = Image.open(io.BytesIO(page.screenshot(type="png"))).convert("RGB")
        frames.append(im.resize((im.width * 3 // 4, im.height * 3 // 4), Image.LANCZOS))
        page.wait_for_timeout(every)


with sync_playwright() as p:
    browser = p.chromium.launch(args=GL)
    page = browser.new_page(viewport={"width": 1280, "height": 760})
    page.goto(URL)
    page.evaluate("localStorage.clear()")
    page.reload()
    sim = page.locator(".sim")
    kicker = sim.locator(".panel__kicker").first
    page.wait_for_timeout(2500)

    def step(n: int):
        sim.locator(".steps__pill").nth(n - 1).click()
        page.wait_for_function(f"document.querySelector('.panel__kicker')?.textContent.includes('Step {n} of 11')")

    # ---- the walkthrough GIF (Beginner mode) ----
    grab(page, 6)
    sim.get_by_role("button", name=SAMPLE).click()
    page.wait_for_function("document.querySelector('.steps__pill:nth-child(1)') !== null")
    grab(page, 14)
    page.wait_for_timeout(4000)  # indexing finishes
    for n, k in ((2, 12), (3, 14), (4, 14), (5, 14)):
        step(n)
        grab(page, k)
    page.screenshot(path=f"{IMG}/store.png")
    step(6)
    sim.get_by_label("Your question").fill(QUESTION)
    grab(page, 5)
    sim.locator("form.ask button[type=submit]").click()
    page.wait_for_function("document.querySelector('.panel__kicker')?.textContent.includes('Step 7 of 11')")
    page.wait_for_timeout(5000)  # the answer has streamed
    for n, k in ((7, 10), (8, 16), (9, 14), (10, 18), (11, 14)):
        step(n)
        grab(page, k)
        if n == 8:
            page.screenshot(path=f"{IMG}/search.png")
        if n == 11:
            sim.get_by_role("tab", name="Data").click()
            page.wait_for_timeout(600)
            page.screenshot(path=f"{IMG}/answer.png")
            sim.get_by_role("tab", name="Explain").click()

    # ---- Advanced mode ----
    page.get_by_role("group", name="Learning mode").get_by_role("button", name="Advanced").click()
    step(8)
    sim.get_by_role("tab", name="Developer").click()
    page.wait_for_timeout(1500)
    page.wait_for_timeout(400)
    page.screenshot(path=f"{IMG}/advanced-search.png")
    step(3)
    sim.locator(".dev").get_by_role("button", name="View chunk boundaries").click()
    page.wait_for_timeout(800)
    page.screenshot(path=f"{IMG}/chunk-boundaries.png")
    page.keyboard.press("Escape")
    sim.locator(".dev .dev__lab").click()
    page.wait_for_timeout(800)
    page.screenshot(path=f"{IMG}/failure-lab.png")
    page.keyboard.press("Escape")
    sim.locator(".lessonsbtn").click()
    page.locator(".devmodal .lesson__item").nth(2).click()  # chunks that are too big
    sim.locator(".lesson__goals").wait_for(timeout=120_000)
    page.wait_for_timeout(2500)
    page.screenshot(path=f"{IMG}/lesson.png")
    sim.get_by_role("button", name="Exit lesson").click()  # puts the document's chunking back
    page.wait_for_timeout(6000)
    browser.close()

# a 256-colour palette from a few frames keeps the GIF small and the colours steady
palette = Image.new("RGB", (frames[0].width, frames[0].height * 4))
for i, f in enumerate(frames[:: max(1, len(frames) // 4)][:4]):
    palette.paste(f, (0, i * f.height))
pal = palette.quantize(colors=128, method=Image.Quantize.MEDIANCUT)
gif = [f.quantize(palette=pal, dither=Image.Dither.NONE) for f in frames]
gif[0].save(f"{IMG}/walkthrough.gif", save_all=True, append_images=gif[1:], duration=220, loop=0, optimize=True)
print(f"{len(frames)} frames → walkthrough.gif")

# leave the database as we found it
for d in json.load(urllib.request.urlopen(f"{API}/api/documents")):
    if d["name"] == SAMPLE:
        urllib.request.urlopen(urllib.request.Request(f"{API}/api/documents/{d['id']}", method="DELETE"))
