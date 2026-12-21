"""Playwright smoke test against a running, fresh simulation."""
from playwright.sync_api import sync_playwright, expect

with sync_playwright() as client:
    browser = client.chromium.launch()
    page = browser.new_page()
    page.goto("http://127.0.0.1:8080")
    expect(page.locator("#mode")).to_contain_text("Simulation")
    page.locator("#run").click()
    expect(page.locator("#output")).to_contain_text("Atlas")
    page.get_by_role("button", name="Pause").first.click()
    expect(page.get_by_role("button", name="Resume")).to_be_visible()
    page.locator("#stream").check()
    page.locator("#run").click()
    expect(page.locator("#output")).to_contain_text("Birch")
    expect(page.locator("#rows")).to_contain_text("Atlas → Birch")
    page.locator("#rows button").first.click()
    expect(page.locator("#record")).to_contain_text("failed")
    page.get_by_role("button", name="Close").click()
    page.get_by_role("button", name="Resume").click()
    page.set_viewport_size({"width": 390, "height": 844})
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    browser.close()
