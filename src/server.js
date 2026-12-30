import http from 'node:http';
import net from 'node:net';
import { Metrics } from './metrics.js';

const MAX_BODY = 256 * 1024;

function json(res, status, body, extra = {}) {
  const payload = JSON.stringify(body, null, 2);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    ...extra,
  });
  res.end(payload);
}

async function body(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error('body too large'), { status: 413 });
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('body must be valid JSON'), { status: 400 });
  }
}

const INDEX = `<!doctype html><meta charset="utf-8"><title>obscura-cdp</title>
<style>body{font:15px/1.6 system-ui,sans-serif;max-width:44rem;margin:3rem auto;padding:0 1rem;color:#222}
code{background:#f2f4f7;padding:.1em .35em;border-radius:4px}td{padding:.25rem .75rem .25rem 0;vertical-align:top}</style>
<h1>obscura-cdp</h1>
<p>A DevTools-Protocol sidecar. It starts one headless browser and hands out its CDP endpoint,
a JSON render API, and health/metrics.</p>
<table>
<tr><td><code>GET /json/version</code></td><td>the browser's DevTools version document</td></tr>
<tr><td><code>GET /json/list</code></td><td>open tabs</td></tr>
<tr><td><code>PUT /json/new?url</code></td><td>open a tab, returns its <code>webSocketDebuggerUrl</code></td></tr>
<tr><td><code>WS /cdp</code></td><td>proxied to the browser; point Playwright's <code>connectOverCDP</code> here</td></tr>
<tr><td><code>POST /render</code></td><td><code>{"url": "...", "screenshot": true}</code> returns title, html, PNG</td></tr>
<tr><td><code>GET /health</code>, <code>GET /metrics</code></td><td>liveness and Prometheus metrics</td></tr>
</table>`;

export function createSidecar({ manager, render, token = null, maxConcurrent = 2, metrics = new Metrics(), logger = console }) {
  let active = 0;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const path = url.pathname;
    metrics.inc('sidecar_requests_total', { method: req.method, path: path.startsWith('/json/') ? '/json/*' : path });

    try {
      if (req.method === 'GET' && (path === '/health' || path === '/healthz')) {
        return json(res, 200, {
          status: manager.state === 'failed' ? 'degraded' : 'ok',
          browser: manager.describe ? manager.describe() : { state: 'mock' },
          active_renders: active,
          max_concurrent: maxConcurrent,
        });
      }
      if (req.method === 'GET' && path === '/metrics') {
        metrics.set('sidecar_active_renders', {}, active);
        return res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8' }).end(metrics.text());
      }
      if (req.method === 'GET' && path === '/') {
        return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(INDEX);
      }

      if (token && !authorized(req, token)) return json(res, 401, { error: 'unauthorized' });

      if (req.method === 'GET' && path === '/json/version') {
        return json(res, 200, rewrite(await manager.version(), req));
      }
      if (req.method === 'GET' && path === '/json/list') {
        const list = await manager.list();
        return json(res, 200, Array.isArray(list) ? list.map((item) => rewrite(item, req)) : list);
      }
      if ((req.method === 'PUT' || req.method === 'POST') && path === '/json/new') {
        // Chrome accepts both /json/new?url=<url> and the older bare /json/new?<url>.
        const raw = url.search.slice(1);
        const target = url.searchParams.get('url') || (raw && !raw.includes('=') ? decodeURIComponent(raw) : '') || 'about:blank';
        return json(res, 200, rewrite(await manager.newPage(target), req));
      }
      if (req.method === 'GET' && path.startsWith('/json/close/')) {
        const id = path.slice('/json/close/'.length);
        return json(res, 200, { closed: await manager.closePage(id) });
      }
      if (req.method === 'POST' && path === '/render') {
        if (active >= maxConcurrent) {
          return json(res, 429, { error: 'too many concurrent renders' }, { 'retry-after': '2' });
        }
        const input = await body(req);
        if (!input.url) return json(res, 400, { error: 'url is required' });
        active += 1;
        const started = Date.now();
        try {
          const result = await render(manager, input);
          metrics.inc('sidecar_renders_total', { result: 'ok' });
          metrics.set('sidecar_last_render_ms', {}, Date.now() - started);
          return json(res, 200, result);
        } catch (err) {
          metrics.inc('sidecar_renders_total', { result: 'error' });
          return json(res, 502, { error: err.message });
        } finally {
          active -= 1;
        }
      }
      return json(res, 404, { error: 'not_found' });
    } catch (err) {
      logger.error?.(`request failed: ${err.message}`);
      return json(res, err.status || 500, { error: err.message });
    }
  });

  // WebSocket proxy: after the client's upgrade request, the browser and the
  // client talk directly. No frame parsing, so any CDP client works unchanged.
  server.on('upgrade', async (req, socket, head) => {
    if (token && !authorized(req, token)) {
      socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
      return;
    }
    try {
      await manager.start();
    } catch (err) {
      socket.end(`HTTP/1.1 502 Bad Gateway\r\n\r\n${err.message}`);
      return;
    }
    let targetPath = req.url;
    if (targetPath === '/cdp' || targetPath === '/cdp/') {
      try {
        const version = await manager.version();
        targetPath = new URL(version.webSocketDebuggerUrl).pathname;
      } catch {
        socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
        return;
      }
    }
    const upstream = net.connect(manager.port, '127.0.0.1', () => {
      const headers = Object.entries(req.headers)
        .filter(([key]) => key.toLowerCase() !== 'host')
        .map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join(', ') : value}`)
        .join('\r\n');
      upstream.write(`${req.method} ${targetPath} HTTP/1.1\r\nhost: 127.0.0.1:${manager.port}\r\n${headers}\r\n\r\n`);
      if (head && head.length) upstream.write(head);
      socket.pipe(upstream);
      upstream.pipe(socket);
      metrics.inc('sidecar_cdp_sessions_total');
    });
    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
    socket.on('close', () => upstream.destroy());
  });

  return server;
}

/**
 * Point DevTools URLs at the sidecar instead of the browser's loopback port, so
 * a client on another machine can connect. Playwright's connectOverCDP reads
 * /json/version and follows the URL it finds there.
 */
function rewrite(target, req) {
  if (!target || typeof target !== 'object') return target;
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost';
  const base = `ws://${host}`;
  const copy = { ...target };
  for (const key of ['webSocketDebuggerUrl', 'devtoolsFrontendUrl']) {
    const value = copy[key];
    if (typeof value === 'string' && value.startsWith('ws://')) {
      const parsed = new URL(value);
      copy[key] = `${base}${parsed.pathname}${parsed.search}`;
    }
  }
  return copy;
}

function authorized(req, token) {
  const header = req.headers.authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return Boolean(match) && match[1] === token;
}
