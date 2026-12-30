#!/usr/bin/env node
import http from 'node:http';
import { BrowserManager } from '../src/browser.js';
import { renderPage } from '../src/render.js';
import { createSidecar } from '../src/server.js';
import { MockEngine, mockRender } from '../src/mock.js';

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') out.help = true;
    else if (arg === '--mock') out.mock = true;
    else if (arg === '--port') out.port = Number(argv[++i]);
    else if (arg === '--host') out.host = argv[++i];
    else if (arg === '--browser') out.browser = argv[++i];
    else if (arg === '--token') out.token = argv[++i];
    else if (arg === '--max-concurrent') out.maxConcurrent = Number(argv[++i]);
    else if (arg === '--idle-shutdown-ms') out.idleShutdownMs = Number(argv[++i]);
    else throw new Error(`unknown argument: ${arg}`);
  }
  return out;
}

const HELP = `obscura-cdp - a DevTools-Protocol sidecar

Usage:
  obscura-cdp [--browser PATH] [--port 9300] [--token SECRET]
  obscura-cdp --mock            # no browser needed; every endpoint answers

Options:
  --browser PATH          browser binary (default: $BROWSER_BIN or "obscura")
  --port N                sidecar port (default: 9300)
  --host HOST             bind address (default: 127.0.0.1)
  --token SECRET          require Authorization: Bearer SECRET
  --max-concurrent N      concurrent /render calls (default 2)
  --idle-shutdown-ms N    stop the browser after N idle ms (default 0 = never)
  --mock                  use the built-in mock engine
  -h, --help              show this help
`;

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  process.stdout.write(HELP);
  process.exit(0);
}

const host = args.host || process.env.HOST || '127.0.0.1';
const port = args.port || Number(process.env.PORT || 9300);
const token = args.token || process.env.SIDECAR_TOKEN || null;
const maxConcurrent = args.maxConcurrent || Number(process.env.MAX_CONCURRENT || 2);
const idleShutdownMs = args.idleShutdownMs ?? Number(process.env.IDLE_SHUTDOWN_MS || 0);

const manager = args.mock
  ? new MockEngine()
  : new BrowserManager({
      binary: args.browser || process.env.BROWSER_BIN || 'obscura',
      args: (process.env.BROWSER_ARGS || '').split(' ').filter(Boolean),
    });
const render = args.mock ? mockRender : renderPage;

const server = createSidecar({ manager, render, token, maxConcurrent });
let lastActivity = Date.now();
server.on('request', () => {
  lastActivity = Date.now();
});

server.listen(port, host, async () => {
  console.log(`obscura-cdp listening on http://${host}:${port}`);
  console.log(`browser: ${args.mock ? 'mock' : manager.binary}`);
  if (!args.mock) {
    try {
      await manager.start();
      console.log(`browser ready: ${JSON.stringify(manager.describe())}`);
    } catch (err) {
      console.error(`browser did not start: ${err.message}`);
      console.error('the sidecar still answers /health and will retry on the next request');
    }
  }
});

if (idleShutdownMs > 0) {
  setInterval(async () => {
    if (manager.state === 'running' && Date.now() - lastActivity > idleShutdownMs) {
      console.log('idle: stopping the browser');
      await manager.stop();
    }
  }, Math.max(1000, Math.floor(idleShutdownMs / 4))).unref();
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    console.log(`${signal} received, stopping`);
    server.close();
    await manager.stop();
    process.exit(0);
  });
}
