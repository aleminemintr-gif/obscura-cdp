import { connectWebSocket } from './ws.js';

/**
 * A Chrome DevTools Protocol client over one WebSocket.
 * Requests are matched to responses by id; events are dispatched by method.
 */
export class CDPClient {
  constructor(connection, { defaultTimeoutMs = 30000 } = {}) {
    this.connection = connection;
    this.defaultTimeoutMs = defaultTimeoutMs;
    this.nextId = 1;
    this.pending = new Map();
    this.handlers = new Map();
    this.closed = false;
    connection.on('message', (buffer) => this.#onMessage(buffer));
    connection.on('close', () => this.#onClose());
  }

  static async connect(wsUrl, options = {}) {
    const connection = await connectWebSocket(wsUrl, { timeoutMs: options.connectTimeoutMs || 10000 });
    return new CDPClient(connection, options);
  }

  on(method, handler) {
    const list = this.handlers.get(method) || [];
    list.push(handler);
    this.handlers.set(method, list);
    return () => {
      const current = this.handlers.get(method) || [];
      this.handlers.set(method, current.filter((h) => h !== handler));
    };
  }

  send(method, params = {}, { timeoutMs } = {}) {
    if (this.closed) return Promise.reject(new Error(`CDP connection closed before ${method}`));
    const id = this.nextId++;
    const message = JSON.stringify({ id, method, params });
    const limit = timeoutMs || this.defaultTimeoutMs;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} timed out after ${limit} ms`));
      }, limit);
      this.pending.set(id, { resolve, reject, timer, method });
      this.connection.send(message);
    });
  }

  #onMessage(buffer) {
    let message;
    try {
      message = JSON.parse(buffer.toString('utf8'));
    } catch {
      return;
    }
    if (message.id !== undefined) {
      const entry = this.pending.get(message.id);
      if (!entry) return;
      this.pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error) entry.reject(new Error(`CDP ${entry.method} failed: ${message.error.message}`));
      else entry.resolve(message.result);
      return;
    }
    if (message.method) {
      for (const handler of this.handlers.get(message.method) || []) {
        try {
          handler(message.params, message);
        } catch {
          /* a broken event handler must not take the session down */
        }
      }
    }
  }

  #onClose() {
    this.closed = true;
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error(`CDP connection closed while waiting for ${entry.method}`));
      this.pending.delete(id);
    }
  }

  close() {
    this.connection.close();
    this.#onClose();
  }
}

/** Wait for one CDP event, with a timeout. */
export function waitForEvent(client, method, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const off = client.on(method, (params) => {
      clearTimeout(timer);
      off();
      resolve(params);
    });
    const timer = setTimeout(() => {
      off();
      reject(new Error(`event ${method} did not arrive within ${timeoutMs} ms`));
    }, timeoutMs);
  });
}
