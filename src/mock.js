import http from 'node:http';

/**
 * A stand-in engine with the same surface as BrowserManager, so the sidecar's
 * HTTP layer can be tested (and demonstrated) without a browser binary.
 */
export class MockEngine {
  constructor() {
    this.state = 'stopped';
    this.port = 1;
    this.pages = 0;
  }

  async start() {
    this.state = 'running';
    return this;
  }

  describe() {
    return { state: this.state, binary: 'mock', port: 0, uptime_s: 0, version: 'MockBrowser/1.0' };
  }

  async version() {
    return { Browser: 'MockBrowser/1.0', 'Protocol-Version': '1.3', webSocketDebuggerUrl: 'ws://127.0.0.1:0/devtools/browser/mock' };
  }

  async list() {
    return [];
  }

  async newPage(url) {
    this.pages += 1;
    return { id: `mock-${this.pages}`, url, webSocketDebuggerUrl: 'ws://127.0.0.1:0/devtools/page/mock' };
  }

  async closePage() {
    return 'Target is closing';
  }

  async stop() {
    this.state = 'stopped';
  }
}

export function mockRender(manager, options) {
  return {
    url: options.url,
    status: 200,
    title: `Mock page for ${options.url}`,
    html: `<html><head><title>Mock page for ${options.url}</title></head><body><p>mock render</p></body></html>`,
    screenshot_png_base64: options.screenshot ? 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' : null,
    timings: { total_ms: 1 },
    browser: manager.describe(),
  };
}

export function startMockBrowser() {
  return http.createServer(() => {});
}
