"""Plays the whole Simulation in a real browser and records it to tests/e2e/screenshots/video/.

    docker run --rm --network host -v "$PWD/tests/e2e:/e2e" -v "$PWD/tests/e2e/screenshots:/out" \
      groundtruth-e2e python /e2e/record_video.py
"""
import json
import re
import shutil
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright

URL = "http://localhost:5173"
OUT = Path("/out/video")
STEP_PAUSE = 4200  # ms per step, long enough for each step's animation

shutil.rmtree(OUT, ignore_errors=True)
with sync_playwright() as p:
    browser = p.chromium.launch(args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
    ctx = browser.new_context(viewport={"width": 1280, "height": 760}, record_video_dir=str(OUT), record_video_size={"width": 1280, "height": 760})
    page = ctx.new_page()
    page.goto(URL)
    page.evaluate("localStorage.clear()")
    page.reload()
    sim = page.locator(".sim")
    page.wait_for_timeout(2500)

    def step(n: int, pause: int = STEP_PAUSE):
        sim.locator(".steps__pill").nth(n - 1).click()
        page.wait_for_timeout(pause)

    sim.get_by_role("button", name="aurora-cloud-employee-handbook.md").click()
    page.wait_for_timeout(4500)
    sim.get_by_role("button", name="Click to read the whole document").click()
    page.wait_for_timeout(2500)
    page.keyboard.press("Escape")
    page.wait_for_timeout(800)
    for n in (2, 3, 4):
        step(n)
    step(5, 3500)
    # look around the database: drag to orbit, scroll to zoom
    box = page.locator(".world3d").bounding_box()
    cx, cy = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    page.mouse.move(cx, cy)
    page.mouse.down()
    for i in range(30):
        page.mouse.move(cx - i * 8, cy - i * 1.5)
        page.wait_for_timeout(30)
    page.mouse.up()
    for _ in range(6):
        page.mouse.wheel(0, -120)
        page.wait_for_timeout(120)
    page.wait_for_timeout(1500)
    sim.get_by_role("button", name="Reset view").click()
    page.wait_for_timeout(1200)
    step(6, 1500)
    sim.get_by_role("button", name="What is the hotel limit in London?").click()
    page.wait_for_timeout(STEP_PAUSE)
    for n in (8, 9, 10, 11):
        step(n)
    page.locator(".glossbtn").click()
    page.wait_for_timeout(3000)
    page.keyboard.press("Escape")
    page.wait_for_timeout(800)

    # Advanced mode: the developer panel and one failure-lab scenario, broken then fixed
    page.get_by_role("group", name="Learning mode").get_by_role("button", name="Advanced").click()
    page.wait_for_timeout(1200)
    dev = sim.locator(".dev")
    dev.evaluate("el => el.scrollIntoView({ block: 'start', behavior: 'smooth' })")
    page.wait_for_timeout(2500)
    dev.locator(".dev__lab").click()
    page.wait_for_timeout(2500)
    page.locator(".devmodal .lab__item", has_text="Vector search misses an exact code").click()
    sim.locator(".scn--broken").wait_for(timeout=120_000)
    sim.locator(".scn").evaluate("el => el.scrollIntoView({ block: 'start', behavior: 'smooth' })")
    page.wait_for_timeout(5000)
    sim.locator(".scn").get_by_role("button", name=re.compile("^Fix it")).click()
    sim.locator(".scn--fixed").wait_for(timeout=120_000)
    page.wait_for_timeout(1500)
    dev.locator(".dev__table").evaluate("el => el.scrollIntoView({ block: 'center', behavior: 'smooth' })")
    page.wait_for_timeout(4500)
    path = page.video.path()
    ctx.close()
    browser.close()
    final = OUT / "groundtruth-rag-simulation.webm"
    Path(path).rename(final)
    print(final)

# leave the database as we found it
for d in json.load(urllib.request.urlopen("http://localhost:8000/api/documents")):
    if d["name"] in ("aurora-cloud-employee-handbook.md", "meridian-valley-railway-operations-manual.md"):
        urllib.request.urlopen(urllib.request.Request(f"http://localhost:8000/api/documents/{d['id']}", method="DELETE"))
