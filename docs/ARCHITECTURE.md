# Architecture

```
bin/sidecar.js     argument parsing, process lifecycle, signals, idle shutdown
src/server.js      HTTP routes, auth, render queue, WebSocket proxy
src/browser.js     spawns and supervises the browser, talks to its DevTools HTTP API
src/cdp.js         a CDP client: request/response by id, event dispatch, timeouts
src/ws.js          WebSocket framing and handshake, client and server side
src/render.js      navigate, wait, evaluate, screenshot
src/mock.js        an engine with the same surface, for tests and demos
```

No dependencies. `node:http`, `node:net`, `node:child_process`, `node:crypto`.

## Why the sidecar exists

A browser is a process with a port, a profile directory, and a habit of dying. Everything that wants to use one ends up rewriting the same supervision code. The sidecar keeps that in one place: it owns the process, knows its state, and exposes the browser in three shapes — the DevTools HTTP API, the CDP WebSocket, and a one-shot render call.

It also makes the browser's address stable. The browser's debugging port is ephemeral and bound to loopback; the sidecar's port is fixed, and it rewrites the URLs it returns so clients can follow them.

## The WebSocket proxy

After the client's upgrade request, the sidecar opens a TCP connection to the browser, replays the request with a corrected `Host`, then pipes both sockets. It never parses frames. That is why Playwright, Puppeteer and hand-written CDP clients all work, including CDP features this code knows nothing about.

`/cdp` is an alias: the sidecar asks the browser for its browser-level WebSocket path and forwards there. `/devtools/...` paths are forwarded untouched, because that is what clients read from `/json/version`.

## The CDP client

`CDPClient` exists for `/render`, where the sidecar itself has to drive the browser: `Page.enable`, `Page.navigate`, wait for `Page.loadEventFired`, poll a selector with `Runtime.evaluate`, then `Page.captureScreenshot`. Messages are matched by id; events go to handlers; every request has a timeout so a wedged browser cannot wedge the sidecar.

## Process supervision

`BrowserManager` picks a free port, creates a private `--user-data-dir`, spawns the binary with `--headless=new` and loopback-only debugging, and polls `/json/version` until it answers or the startup deadline passes. It records the last 4 KB of stderr so a failed start can explain itself. If the process exits while running, the state goes to `stopped` and the next request starts it again.

Concurrent `/render` calls are capped. Over the cap the sidecar answers `429` immediately instead of queueing work nobody is waiting for.

## Deliberate omissions

- No per-connection browser isolation: that is sockpuppetbrowser's job, and it does it better.
- No page pool, no session store: a tab is opened and closed per render.
- No TLS, no user accounts: a shared bearer token and a private network are the intended deployment.
- No CDP protocol model: the client speaks method names, so a new CDP feature needs no code here.
