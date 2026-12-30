# Using obscura-cdp with changedetection.io

changedetection.io renders JavaScript pages through Playwright, and its Playwright fetcher connects to an existing browser over CDP:

```python
# changedetectionio/content_fetchers/playwright.py
self.browser_connection_url = os.getenv("PLAYWRIGHT_DRIVER_URL", 'ws://playwright-chrome:3000')
...
browser = await browser_type.connect_over_cdp(self.browser_connection_url, timeout=60000)
```

So it needs a WebSocket that speaks CDP — exactly what this sidecar exposes at `/cdp`.

## docker compose

```yaml
services:
  changedetection:
    image: ghcr.io/dgtlmoon/changedetection.io
    ports: ["5000:5000"]
    environment:
      - PLAYWRIGHT_DRIVER_URL=ws://obscura-cdp:9300/cdp
      # Obscura does not implement Page.setBypassCSP; changedetection asks for it unless told not to.
      - PLAYWRIGHT_BYPASS_CSP=false
    volumes: ["changedetection:/datastore"]
    depends_on: [obscura-cdp]

  obscura-cdp:
    build: .
    environment:
      - BROWSER_BIN=chromium          # or the path to the Obscura binary
      - MAX_CONCURRENT=2
    restart: unless-stopped

volumes:
  changedetection:
```

With Chrome inside the container, drop `PLAYWRIGHT_BYPASS_CSP=false`; it only exists for engines that lack that CDP method.

## What to expect

- changedetection opens a connection per fetch and calls `browser.new_context()`, so tabs are isolated per check even though the browser process is shared.
- Screenshots and the visual selector work because they are ordinary CDP calls (`Page.captureScreenshot`, `Runtime.evaluate`).
- If the browser dies, the next check restarts it. `/health` shows the state and the last error.
- Memory: a Chrome process runs around 200 MB-1.5 GB depending on the page; Obscura reports tens of megabytes for the same page. Either way the sidecar adds almost nothing.

## If you need a fresh browser per connection

Use sockpuppetbrowser as `PLAYWRIGHT_DRIVER_URL` instead. This sidecar gives you one supervised browser and a tab per render; sockpuppet gives you one browser per connection. Pick by isolation needs and memory budget.
