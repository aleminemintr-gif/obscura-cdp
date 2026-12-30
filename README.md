# obscura-cdp

A small sidecar that runs **one headless browser** and hands it to other software over the Chrome DevTools Protocol: a stable CDP endpoint, a JSON render API, health and metrics. It works with Obscura, Chrome, Chromium, or any other binary that accepts `--remote-debugging-port`.

This is the standalone rebuild of the `obscura-cdp` sidecar staged on a private Coolify box in December 2026, where it existed only as a deployment. This version is a normal program: one command, no Docker required, no cloud account, no browser binary assumed until you point it at one.

```
 client (Playwright connect_over_cdp, Puppeteer, raw CDP)
        |
        v
   obscura-cdp :9300  --- /cdp, /json/*  --->  browser (obscura | chrome) :ephemeral
        |                                         ^
        +--- POST /render ------------------------+
             (navigate, wait, DOM + PNG)
```

## Quick start

```bash
git clone <this repo> && cd obscura-cdp

# 1. Try it with no browser at all: every endpoint answers from a mock engine.
node bin/sidecar.js --mock

# 2. Or point it at a real browser binary.
node bin/sidecar.js --browser google-chrome
node bin/sidecar.js --browser obscura          # if you have Obscura on PATH
```

Then:

```bash
curl -s localhost:9300/health | jq
curl -s localhost:9300/json/version | jq
curl -s -X POST localhost:9300/render -H 'content-type: application/json' \
  -d '{"url":"https://example.com","screenshot":true,"waitForSelector":"body"}' | jq '{title,status,timings}'
```

The sidecar starts the browser on demand, picks a free port for it, keeps it alive between requests, and restarts it if it dies. `/health` tells you what state it is in.

## What it exposes

| endpoint | what it does |
|---|---|
| `GET /health` | sidecar state, browser state, version, active renders |
| `GET /metrics` | Prometheus counters and the last render time |
| `GET /json/version` | the browser's DevTools version document, with the WebSocket URL rewritten to the sidecar |
| `GET /json/list` | open tabs, URLs rewritten the same way |
| `PUT /json/new?url` | open a tab, returns its `webSocketDebuggerUrl` |
| `GET /json/close/{id}` | close a tab |
| `WS /cdp` | the browser's CDP endpoint, proxied byte for byte |
| `WS /devtools/...` | same, for clients that follow the URL from `/json/version` |
| `POST /render` | navigate, wait, return `{title, status, url, html, screenshot_png_base64, timings}` |

The CDP proxy is a raw socket pipe after the handshake: no frame parsing, no protocol translation, so every CDP client and every CDP feature works exactly as it would against the browser directly.

## Using it from Playwright

```python
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    browser = p.chromium.connect_over_cdp("ws://127.0.0.1:9300/cdp")
    page = browser.new_context().new_page()
    page.goto("https://example.com")
    print(page.title())
    browser.close()
```

## Using it with changedetection.io

changedetection.io's Playwright fetcher connects with `connect_over_cdp(PLAYWRIGHT_DRIVER_URL)` (`changedetectionio/content_fetchers/playwright.py`, line 317), so a CDP WebSocket is exactly what it needs:

```yaml
environment:
  - PLAYWRIGHT_DRIVER_URL=ws://obscura-cdp:9300/cdp
  # Obscura does not implement Page.setBypassCSP, so tell changedetection not to ask for it.
  - PLAYWRIGHT_BYPASS_CSP=false
```

Two differences from the `sockpuppetbrowser` image changedetection normally recommends: this sidecar keeps **one** browser and gives each connection a fresh tab, where sockpuppet starts a fresh browser per connection; and the browser here is whatever you installed, so a small binary like Obscura costs a fraction of the memory Chrome does.

## Configuration

Flags, or the environment variables beside them:

| flag | env | default | meaning |
|---|---|---|---|
| `--browser PATH` | `BROWSER_BIN` | `obscura` | browser binary |
| `--port N` | `PORT` | `9300` | sidecar port |
| `--host HOST` | `HOST` | `127.0.0.1` | bind address |
| `--token SECRET` | `SIDECAR_TOKEN` | none | require `Authorization: Bearer SECRET` |
| `--max-concurrent N` | `MAX_CONCURRENT` | `2` | concurrent `/render` calls before `429` |
| `--idle-shutdown-ms N` | `IDLE_SHUTDOWN_MS` | `0` | stop the browser after N idle ms (`0` = never) |
| `--mock` | — | off | use the built-in mock engine |

Extra browser arguments come from `BROWSER_ARGS` (space separated), for example `BROWSER_ARGS="--no-sandbox --disable-dev-shm-usage"` in a container.

The browser is always started with `--remote-debugging-port`, `--remote-debugging-address=127.0.0.1`, a private `--user-data-dir`, and `--headless=new` unless `headless` is turned off in code. The debugging port is bound to loopback only; the sidecar is the only way in.

## Run it in a container

```bash
docker build -t obscura-cdp .
docker run --rm -p 127.0.0.1:9300:9300 obscura-cdp
```

The image installs Debian's `chromium` and sets `BROWSER_BIN=chromium`. To use Obscura instead, download its release binary, mount it, and set `BROWSER_BIN` to its path.

## Run it as a service

`systemd/obscura-cdp.service` runs it as an unprivileged user. Set `BROWSER_BIN` in `/etc/obscura-cdp/env`.

## Tests

```bash
npm test
```

32 tests, no dependencies to install. They cover the WebSocket codec (length forms, masking, fragmentation, UTF-8, partial buffers), the CDP client against a scripted CDP server (responses, errors, events, timeouts, disconnects), the HTTP layer (health, URL rewriting, render, 429 at the concurrency cap, token auth, metrics), and — when a Chrome-compatible binary is on `PATH` — a real browser: start, version, open a page, render a page whose DOM is built by JavaScript, and capture a PNG. The real-browser tests skip themselves when no browser is installed.

## Limits, honestly

- One browser process, shared. Isolation is per tab, not per browser. For per-connection browser isolation you want sockpuppetbrowser instead.
- `/render` is a convenience for "give me the DOM and a picture". Anything interactive should use the CDP endpoint directly.
- No authentication beyond an optional shared bearer token, no TLS: it is meant for a private network or a sidecar in the same compose file.
- The browser runs as the same user as the sidecar. Run the sidecar as an unprivileged user and keep the debugging port on loopback.

## License

MIT. See [LICENSE](LICENSE).
