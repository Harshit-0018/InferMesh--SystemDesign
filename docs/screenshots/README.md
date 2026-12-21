# Dashboard captures

The [capture workflow](../../.github/workflows/screenshots.yml) starts an isolated simulation with no provider secrets. Chromium sends traffic, pauses Atlas, verifies fallback to Birch, then checks the mobile layout. The job publishes traffic.png, failover.png and mobile.png here. If branch protection blocks the commit, download the dashboard artifact from the workflow run.

To reproduce locally, install Node 24 and Python with Playwright, run `python -m playwright install chromium`, then `python screenshots.py` from the repository root.
