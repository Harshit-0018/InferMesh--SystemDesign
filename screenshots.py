"""Capture only an isolated local simulation. Never attach to a live gateway."""
import os
import subprocess
import tempfile
import time
import urllib.request
import json
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parent
dest = root / "docs" / "screenshots"
dest.mkdir(parents=True, exist_ok=True)
base = "http://127.0.0.1:18771"
with tempfile.TemporaryDirectory() as folder:
    env = {k: os.environ[k] for k in ("PATH", "SystemRoot", "TEMP", "TMP") if k in os.environ}
    env.update(DB=str(Path(folder) / "capture.db"), PORT="18771", WORKERS="1",
               DAILY_UNITS='{"sandbox":180}', REPLICA="local")
    proc = subprocess.Popen(["node", "server.js"], cwd=root, env=env)
    try:
        for _ in range(100):
            if proc.poll() is not None:
                raise RuntimeError("Capture server stopped")
            try:
                with urllib.request.urlopen(base + "/health", timeout=1) as r:
                    assert json.load(r)["mode"] == "simulation"
                break
            except OSError:
                time.sleep(.1)
        else:
            raise RuntimeError("Simulation unavailable")
        with sync_playwright() as client:
            browser = client.chromium.launch()
            page = browser.new_page(viewport={"width": 1360, "height": 1080}, device_scale_factor=1)
            page.goto(base)
            expect(page.locator("#mode")).to_contain_text("Simulation")
            for i in range(40):
                response = page.request.post(base + "/v1/chat/completions",
                    headers={"Authorization": "Bearer demo-key"},
                    data={"model": ["auto","fast","economy","auto","fast"][i%5],
                          "cache": i%4==0, "messages":[{"role":"user","content":"Explain retries."}]})
                assert response.ok
            page.locator("#compare").click()
            expect(page.locator("#estimates")).to_contain_text("Birch")
            page.locator("#run").click()
            expect(page.locator("#output")).to_contain_text("Atlas")
            expect(page.locator("#rows tr")).to_have_count(41)
            page.evaluate("window.scrollTo(0,0)")
            page.screenshot(path=dest / "traffic.png")
            page.get_by_role("button", name="Pause").first.click()
            expect(page.get_by_role("button", name="Resume")).to_be_visible()
            page.locator("#run").click()
            expect(page.locator("#output")).to_contain_text("Birch")
            expect(page.locator("#rows tr").first).to_contain_text("Atlas → Birch")
            page.locator("#rows button").first.click()
            expect(page.locator("#record")).to_contain_text("failed")
            expect(page.locator("#record")).to_contain_text("success")
            page.evaluate("window.scrollTo(0,0)")
            page.screenshot(path=dest / "failover.png")
            page.get_by_role("button", name="Close").click()
            page.set_viewport_size({"width":390,"height":844})
            page.evaluate("window.scrollTo(0,0)")
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            page.screenshot(path=dest / "mobile.png")
            browser.close()
    finally:
        proc.terminate()
        proc.wait(timeout=10)
