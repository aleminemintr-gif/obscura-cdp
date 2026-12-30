import test from 'node:test';
import assert from 'node:assert/strict';
import { createSidecar } from '../src/server.js';
import { MockEngine, mockRender } from '../src/mock.js';

async function start(options = {}) {
  const manager = new MockEngine();
  const server = createSidecar({ manager, render: mockRender, ...options });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { server, base, manager };
}

const post = (url, body, headers = {}) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

test('health reports the engine', async () => {
  const { server, base } = await start();
  const body = await (await fetch(`${base}/health`)).json();
  server.close();
  assert.equal(body.status, 'ok');
  assert.equal(body.browser.binary, 'mock');
});

test('the index page explains the endpoints', async () => {
  const { server, base } = await start();
  const text = await (await fetch(`${base}/`)).text();
  server.close();
  assert.match(text, /json\/version/);
  assert.match(text, /\/render/);
});

test('DevTools URLs are rewritten to point at the sidecar', async () => {
  const { server, base } = await start();
  const body = await (await fetch(`${base}/json/version`)).json();
  const port = new URL(base).port;
  server.close();
  assert.equal(body.Browser, 'MockBrowser/1.0');
  assert.ok(body.webSocketDebuggerUrl.includes(`127.0.0.1:${port}`), body.webSocketDebuggerUrl);
});

test('a new tab is opened and its URL rewritten', async () => {
  const { server, base } = await start();
  const res = await fetch(`${base}/json/new?https://example.test`, { method: 'PUT' });
  const body = await res.json();
  server.close();
  assert.equal(res.status, 200);
  assert.equal(body.url, 'https://example.test');
  assert.ok(body.webSocketDebuggerUrl.startsWith('ws://127.0.0.1:'));
});

test('render returns the document and a screenshot', async () => {
  const { server, base } = await start();
  const res = await post(`${base}/render`, { url: 'https://example.test', screenshot: true });
  const body = await res.json();
  server.close();
  assert.equal(res.status, 200);
  assert.equal(body.title, 'Mock page for https://example.test');
  assert.match(body.html, /mock render/);
  assert.ok(body.screenshot_png_base64.length > 10);
});

test('render without a url is a 400', async () => {
  const { server, base } = await start();
  const res = await post(`${base}/render`, {});
  server.close();
  assert.equal(res.status, 400);
});

test('render reports a failure as 502', async () => {
  const { server, base } = await start({
    render: async () => {
      throw new Error('navigation failed');
    },
  });
  const res = await post(`${base}/render`, { url: 'https://example.test' });
  const body = await res.json();
  server.close();
  assert.equal(res.status, 502);
  assert.match(body.error, /navigation failed/);
});

test('concurrent renders over the cap get 429', async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const { server, base } = await start({
    maxConcurrent: 1,
    render: async (manager, input) => {
      await gate;
      return mockRender(manager, input);
    },
  });
  const first = post(`${base}/render`, { url: 'https://example.test' });
  await new Promise((r) => setTimeout(r, 50));
  const second = await post(`${base}/render`, { url: 'https://example.test' });
  release();
  await first;
  server.close();
  assert.equal(second.status, 429);
});

test('a token protects everything except health and metrics', async () => {
  const { server, base } = await start({ token: 'secret-token' });
  const unauthorized = await fetch(`${base}/json/version`);
  const authorized = await fetch(`${base}/json/version`, { headers: { authorization: 'Bearer secret-token' } });
  const health = await fetch(`${base}/health`);
  const metrics = await fetch(`${base}/metrics`);
  server.close();
  assert.equal(unauthorized.status, 401);
  assert.equal(authorized.status, 200);
  assert.equal(health.status, 200);
  assert.equal(metrics.status, 200);
});

test('unknown paths are 404 and invalid JSON is 400', async () => {
  const { server, base } = await start();
  const missing = await fetch(`${base}/nope`);
  const bad = await fetch(`${base}/render`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{oops' });
  server.close();
  assert.equal(missing.status, 404);
  assert.equal(bad.status, 400);
});

test('metrics are exposed in Prometheus format', async () => {
  const { server, base } = await start();
  await post(`${base}/render`, { url: 'https://example.test' });
  const text = await (await fetch(`${base}/metrics`)).text();
  server.close();
  assert.match(text, /sidecar_uptime_seconds/);
  assert.match(text, /sidecar_renders_total\{result="ok"\} 1/);
});
