# API reference

Base URL `http://<host>:<port>`. JSON everywhere except `/` (HTML) and `/metrics` (text).

If `SIDECAR_TOKEN` is set, every endpoint except `/health` and `/metrics` requires `Authorization: Bearer <token>`. A wrong or missing token is `401 {"error":"unauthorized"}`.

## GET /health

```json
{
  "status": "ok",
  "browser": { "state": "running", "binary": "google-chrome", "port": 41231, "uptime_s": 12, "version": "Chrome/159.0", "error": null },
  "active_renders": 0,
  "max_concurrent": 2
}
```

`status` is `ok`, or `degraded` when the browser failed to start. The sidecar stays up either way and retries on the next request.

## GET /metrics

```
sidecar_uptime_seconds 12.4
sidecar_active_renders 0
sidecar_last_render_ms 393
sidecar_renders_total{result="ok"} 4
sidecar_requests_total{method="POST",path="/render"} 4
sidecar_cdp_sessions_total 1
```

## GET /json/version

The browser's own DevTools document, with `webSocketDebuggerUrl` and `devtoolsFrontendUrl` rewritten to point at the sidecar. That is what makes a client on another machine able to connect: it reads this document and follows the URL.

```json
{ "Browser": "Chrome/159.0", "Protocol-Version": "1.3", "webSocketDebuggerUrl": "ws://sidecar:9300/devtools/browser/22aa4c6f-…" }
```

## GET /json/list

Open tabs, each with its `webSocketDebuggerUrl` rewritten the same way.

## PUT /json/new?url=…

Opens a tab. Both `?url=<encoded>` and the older bare `?<encoded url>` form are accepted. Returns the target description with the rewritten WebSocket URL. `POST` is accepted as well, for clients that use it.

## GET /json/close/{id}

Closes the tab. Returns `{"closed": "Target is closing"}` or `{"closed": null}` when the browser refuses.

## WebSocket /cdp and /devtools/…

The upgrade is relayed to the browser after the handshake, then the two sockets are piped into each other. `/cdp` resolves to the browser-level target; any `/devtools/...` path is forwarded as-is, so clients that follow `/json/version` work unchanged.

## POST /render

```json
{
  "url": "https://example.com",
  "waitMs": 0,
  "waitForSelector": "#app p",
  "screenshot": true,
  "fullPage": false,
  "viewport": { "width": 1280, "height": 800 },
  "timeoutMs": 20000
}
```

| field | default | meaning |
|---|---|---|
| `url` | required | page to open |
| `waitMs` | 0 | extra wait after load |
| `waitForSelector` | none | wait until this CSS selector matches |
| `screenshot` | false | include a PNG as base64 |
| `fullPage` | false | capture the whole page, not the viewport |
| `viewport` | 1280×800 | device metrics |
| `timeoutMs` | 20000 | per-step timeout |

Response:

```json
{
  "url": "https://example.com/",
  "status": 200,
  "title": "Example Domain",
  "html": "<!doctype html>…",
  "screenshot_png_base64": "iVBORw0…",
  "timings": { "open_ms": 21, "load_ms": 24, "selector_ms": 306, "screenshot_ms": 28, "total_ms": 393 },
  "browser": { "state": "running", "binary": "google-chrome", "version": "Chrome/159.0" }
}
```

Status codes: `200` ok, `400` no `url` or body is not JSON, `429` over `max_concurrent` (with `Retry-After`), `502` the page could not be rendered (navigation error, selector timeout, browser crash) with the reason in `error`.

## GET /

A short HTML page listing the endpoints. Useful as a "what is this port" page.
