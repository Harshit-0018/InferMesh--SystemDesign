# Dashboard captures

## Exported from the simulation

Run `npm run capture` to send 48 requests to an isolated gateway, pause Atlas and export the measured views. Both views can also be downloaded from the dashboard.

![Request latency and cache overview](traffic.svg)

![Two attempts for one successful request](failover.svg)

## Browser screenshots

The [capture workflow](../../.github/workflows/screenshots.yml) starts an isolated simulation with no provider secrets. Chromium sends traffic, pauses Atlas, verifies fallback to Birch, then checks the mobile layout. The publication job inserts the screenshots into the main README only after all three PNG files are present. If branch protection blocks a commit, the dashboard artifact is available on a successful capture job.

To reproduce locally, use Node 24 and Python with Playwright. From the repository root run:

```bash
python -m pip install playwright==1.51.0
python -m playwright install chromium
python screenshots.py
python docs/screenshots/gallery.py
```

The gallery script only updates the text between the two browser-gallery markers. Repeating it does not duplicate the images.
