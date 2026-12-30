import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

/**
 * Supervises one headless browser process and talks to its DevTools HTTP
 * endpoint. The binary is configurable: Obscura, Chrome, Chromium, Edge, or
 * anything else that exposes --remote-debugging-port.
 */
export class BrowserManager {
  constructor(options = {}) {
    this.binary = options.binary || process.env.BROWSER_BIN || 'obscura';
    this.args = options.args || [];
    this.headless = options.headless !== false;
    this.startupTimeoutMs = options.startupTimeoutMs || 20000;
    this.userDataDir = options.userDataDir || null;
    this.keepUserDataDir = Boolean(options.keepUserDataDir);
    this.port = options.port || 0;
    this.state = 'stopped';
    this.lastError = null;
    this.process = null;
    this.pages = 0;
    this.startedAt = null;
  }

  get base() {
    return `http://127.0.0.1:${this.port}`;
  }

  async start() {
    if (this.state === 'running') return this;
    if (this.state === 'starting') {
      while (this.state === 'starting') await new Promise((r) => setTimeout(r, 25));
      if (this.state === 'running') return this;
      throw new Error(this.lastError || 'browser failed to start');
    }
    this.state = 'starting';
    this.lastError = null;
    try {
      this.port = this.port || (await freePort());
      const dataDir = this.userDataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'obscura-cdp-'));
      this.dataDir = dataDir;
      const args = [
        `--remote-debugging-port=${this.port}`,
        '--remote-debugging-address=127.0.0.1',
        `--user-data-dir=${dataDir}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-networking',
        '--disable-dev-shm-usage',
        '--disable-gpu',
        ...(this.headless ? ['--headless=new'] : []),
        ...this.args,
        'about:blank',
      ];
      this.process = spawn(this.binary, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      this.stderr = '';
      this.process.stderr.on('data', (chunk) => {
        this.stderr = (this.stderr + chunk.toString()).slice(-4000);
      });
      this.process.once('exit', (code, signal) => {
        if (this.state === 'running') {
          this.state = 'stopped';
          this.lastError = `browser exited (code ${code}, signal ${signal})`;
        }
      });
      this.process.once('error', (err) => {
        this.lastError = `cannot start ${this.binary}: ${err.message}`;
      });
      await this.#waitForDevTools();
      this.state = 'running';
      this.startedAt = Date.now();
      return this;
    } catch (err) {
      this.state = 'failed';
      this.lastError = err.message;
      this.#kill();
      throw err;
    }
  }

  async #waitForDevTools() {
    const deadline = Date.now() + this.startupTimeoutMs;
    let lastError = null;
    while (Date.now() < deadline) {
      if (this.process && this.process.exitCode !== null) {
        throw new Error(`browser exited during startup: ${this.lastError || this.stderr.trim().slice(-300)}`);
      }
      try {
        const res = await fetch(`${this.base}/json/version`, { signal: AbortSignal.timeout(1000) });
        if (res.ok) {
          this.versionInfo = await res.json();
          return;
        }
      } catch (err) {
        lastError = err;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(
      `browser DevTools endpoint did not come up within ${this.startupTimeoutMs} ms` +
        (this.stderr ? `: ${this.stderr.trim().slice(-300)}` : lastError ? `: ${lastError.message}` : ''),
    );
  }

  async #json(pathname, init) {
    await this.start();
    const res = await fetch(`${this.base}${pathname}`, { signal: AbortSignal.timeout(10000), ...init });
    const text = await res.text();
    if (!res.ok) throw new Error(`${pathname} returned ${res.status}: ${text.slice(0, 200)}`);
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`${pathname} did not return JSON`);
    }
  }

  version() {
    return this.#json('/json/version');
  }

  list() {
    return this.#json('/json/list');
  }

  /** Open a new tab and return its target description (with webSocketDebuggerUrl). */
  async newPage(url = 'about:blank') {
    const target = `/json/new?${encodeURIComponent(url)}`;
    // Chrome needs PUT since 111; older builds and Obscura accept GET.
    try {
      const page = await this.#json(target, { method: 'PUT' });
      this.pages += 1;
      return page;
    } catch (err) {
      const page = await this.#json(target, { method: 'GET' });
      this.pages += 1;
      return page;
    }
  }

  async closePage(id) {
    try {
      return await this.#json(`/json/close/${id}`);
    } catch {
      return null;
    }
  }

  async stop() {
    if (!this.process) {
      this.state = 'stopped';
      return;
    }
    const proc = this.process;
    this.process = null;
    this.state = 'stopped';
    proc.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        proc.kill('SIGKILL');
        resolve();
      }, 3000);
      proc.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    if (!this.keepUserDataDir && this.dataDir) {
      try {
        fs.rmSync(this.dataDir, { recursive: true, force: true });
      } catch {
        /* best effort */
      }
    }
  }

  #kill() {
    if (this.process) {
      this.process.kill('SIGKILL');
      this.process = null;
    }
  }

  describe() {
    return {
      state: this.state,
      binary: this.binary,
      port: this.port,
      uptime_s: this.startedAt ? Math.round((Date.now() - this.startedAt) / 1000) : 0,
      version: this.versionInfo ? this.versionInfo.Browser || this.versionInfo.browser : null,
      error: this.lastError,
    };
  }
}

export function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}
