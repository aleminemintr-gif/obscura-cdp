import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { BrowserManager, freePort } from '../src/browser.js';
import { renderPage } from '../src/render.js';

/** Find a Chrome-compatible binary, or null. The browser tests skip without one. */
function findBrowser() {
  const candidates = [process.env.BROWSER_BIN, 'google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'obscura'];
  for (const candidate of candidates) {
    if (!candidate) continue;
    for (const dir of (process.env.PATH || '').split(':')) {
      const full = path.join(dir, candidate);
      if (fs.existsSync(full)) return full;
    }
  }
  return null;
}

const browser = findBrowser();
const skip = browser ? false : 'no Chrome-compatible browser on PATH';

function site() {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><title>Sidecar test</title><h1 id="h">static</h1><div id="app"></div>
      <script>setTimeout(function(){document.getElementById('app').innerHTML='<p>from js</p>';},150);</script>`);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

test('freePort returns a usable port', async () => {
  const port = await freePort();
  assert.ok(port > 1024);
});

test('a real browser starts, reports a version and opens a page', { skip }, async () => {
  const manager = new BrowserManager({ binary: browser, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  try {
    await manager.start();
    const version = await manager.version();
    assert.match(version.Browser || '', /Chrome|Chromium|Obscura/i);
    const page = await manager.newPage('about:blank');
    assert.ok(page.id);
    assert.ok(page.webSocketDebuggerUrl.startsWith('ws://'));
    await manager.closePage(page.id);
  } finally {
    await manager.stop();
  }
});

test('renderPage returns the DOM after JavaScript has run', { skip }, async () => {
  const server = await site();
  const manager = new BrowserManager({ binary: browser, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  try {
    const result = await renderPage(manager, {
      url: `http://127.0.0.1:${server.address().port}/`,
      waitForSelector: '#app p',
      screenshot: true,
    });
    assert.equal(result.title, 'Sidecar test');
    assert.match(result.html, /from js/);
    assert.ok(result.screenshot_png_base64.length > 100);
    assert.ok(result.timings.total_ms >= 0);
  } finally {
    await manager.stop();
    server.close();
  }
});

test('a navigation to a dead port is reported as an error', { skip }, async () => {
  const manager = new BrowserManager({ binary: browser, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  try {
    await assert.rejects(renderPage(manager, { url: 'http://127.0.0.1:1/', timeoutMs: 5000 }));
  } finally {
    await manager.stop();
  }
});

test('a browser that cannot start fails with a clear message', async () => {
  const manager = new BrowserManager({ binary: '/nonexistent/browser', startupTimeoutMs: 2000 });
  await assert.rejects(manager.start(), /cannot start|did not come up/);
  assert.equal(manager.state, 'failed');
});
