import crypto from 'node:crypto';
import net from 'node:net';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export const OPCODE = { CONT: 0x0, TEXT: 0x1, BINARY: 0x2, CLOSE: 0x8, PING: 0x9, PONG: 0xa };

/** Encode one frame. Clients must mask; servers must not. */
export function encodeFrame(payload, { opcode = OPCODE.TEXT, mask = true, fin = true } = {}) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  const length = data.length;
  let header;
  if (length < 126) {
    header = Buffer.alloc(2);
    header[1] = length;
  } else if (length < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  header[0] = (fin ? 0x80 : 0) | (opcode & 0x0f);
  if (!mask) return Buffer.concat([header, data]);
  header[1] |= 0x80;
  const key = crypto.randomBytes(4);
  const masked = Buffer.allocUnsafe(length);
  for (let i = 0; i < length; i += 1) masked[i] = data[i] ^ key[i % 4];
  return Buffer.concat([header, key, masked]);
}

/**
 * Pull as many complete frames as the buffer holds.
 * Returns { frames: [{opcode, payload, fin}], rest }.
 */
export function decodeFrames(buffer) {
  const frames = [];
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const first = buffer[offset];
    const second = buffer[offset + 1];
    const fin = (first & 0x80) !== 0;
    const opcode = first & 0x0f;
    const masked = (second & 0x80) !== 0;
    let length = second & 0x7f;
    let cursor = offset + 2;
    if (length === 126) {
      if (cursor + 2 > buffer.length) break;
      length = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (length === 127) {
      if (cursor + 8 > buffer.length) break;
      length = Number(buffer.readBigUInt64BE(cursor));
      cursor += 8;
    }
    let maskKey = null;
    if (masked) {
      if (cursor + 4 > buffer.length) break;
      maskKey = buffer.subarray(cursor, cursor + 4);
      cursor += 4;
    }
    if (cursor + length > buffer.length) break;
    let payload = buffer.subarray(cursor, cursor + length);
    if (masked) {
      const unmasked = Buffer.allocUnsafe(length);
      for (let i = 0; i < length; i += 1) unmasked[i] = payload[i] ^ maskKey[i % 4];
      payload = unmasked;
    } else {
      payload = Buffer.from(payload);
    }
    frames.push({ fin, opcode, payload });
    offset = cursor + length;
  }
  return { frames, rest: buffer.subarray(offset) };
}

export function acceptKey(key) {
  return crypto.createHash('sha1').update(key + GUID).digest('base64');
}

/**
 * A WebSocket connection over an already-open socket, with framing and a small
 * message API. Used both by the CDP client and by the test server.
 */
export class WebSocketConnection {
  constructor(socket, { mask }) {
    this.socket = socket;
    this.mask = mask;
    this.buffer = Buffer.alloc(0);
    this.closed = false;
    this.handlers = { message: [], close: [], error: [] };
    this.fragments = [];
    socket.on('data', (chunk) => this.#onData(chunk));
    socket.on('close', () => this.#closed());
    socket.on('error', (err) => this.#emit('error', err));
  }

  on(event, handler) {
    (this.handlers[event] || (this.handlers[event] = [])).push(handler);
    return this;
  }

  #emit(event, value) {
    for (const handler of this.handlers[event] || []) handler(value);
  }

  #onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const { frames, rest } = decodeFrames(this.buffer);
    this.buffer = rest;
    for (const frame of frames) {
      if (frame.opcode === OPCODE.PING) {
        this.socket.write(encodeFrame(frame.payload, { opcode: OPCODE.PONG, mask: this.mask }));
        continue;
      }
      if (frame.opcode === OPCODE.PONG) continue;
      if (frame.opcode === OPCODE.CLOSE) {
        this.close();
        continue;
      }
      if (frame.opcode === OPCODE.CONT) {
        this.fragments.push(frame.payload);
        if (frame.fin) {
          const whole = Buffer.concat(this.fragments);
          this.fragments = [];
          this.#emit('message', whole);
        }
        continue;
      }
      if (!frame.fin) {
        this.fragments = [frame.payload];
        continue;
      }
      this.#emit('message', frame.payload);
    }
  }

  #closed() {
    if (this.closed) return;
    this.closed = true;
    this.#emit('close');
  }

  send(text) {
    if (this.closed) return false;
    this.socket.write(encodeFrame(text, { opcode: OPCODE.TEXT, mask: this.mask }));
    return true;
  }

  close() {
    if (this.closed) return;
    try {
      this.socket.write(encodeFrame(Buffer.alloc(0), { opcode: OPCODE.CLOSE, mask: this.mask }));
    } catch {
      /* the socket may already be gone */
    }
    this.socket.end();
    this.#closed();
  }
}

/** Perform the client side of the WebSocket handshake over a fresh TCP socket. */
export function connectWebSocket(url, { timeoutMs = 10000 } = {}) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'ws:') throw new Error(`only ws:// is supported, got ${parsed.protocol}`);
  const port = Number(parsed.port || 80);
  const key = crypto.randomBytes(16).toString('base64');

  return new Promise((resolve, reject) => {
    const socket = net.connect(port, parsed.hostname);
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(new Error(`websocket handshake timed out after ${timeoutMs} ms`));
    }, timeoutMs);

    socket.once('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    socket.once('connect', () => {
      const path = `${parsed.pathname}${parsed.search || ''}`;
      socket.write(
        `GET ${path} HTTP/1.1\r\n` +
          `Host: ${parsed.host}\r\n` +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          `Sec-WebSocket-Key: ${key}\r\n` +
          'Sec-WebSocket-Version: 13\r\n\r\n',
      );
    });

    const onData = (chunk) => {
      const text = chunk.toString('latin1');
      const end = text.indexOf('\r\n\r\n');
      if (end === -1) return;
      socket.removeListener('data', onData);
      clearTimeout(timer);
      const head = text.slice(0, end);
      const status = Number(head.split(' ')[1]);
      const expected = acceptKey(key);
      if (status !== 101 || !head.toLowerCase().includes(`sec-websocket-accept: ${expected.toLowerCase()}`)) {
        settled = true;
        socket.destroy();
        reject(new Error(`websocket handshake refused: ${head.split('\r\n')[0]}`));
        return;
      }
      settled = true;
      const rest = chunk.subarray(Buffer.byteLength(head, 'latin1') + 4);
      const connection = new WebSocketConnection(socket, { mask: true });
      if (rest.length) connection.buffer = Buffer.concat([rest, connection.buffer]);
      resolve(connection);
    };
    socket.on('data', onData);
  });
}

/** Server side of the handshake, used by the test double and by anything embedding this module. */
export function acceptWebSocket(req, socket) {
  const key = req.headers['sec-websocket-key'];
  if (!key) {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    return null;
  }
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`,
  );
  return new WebSocketConnection(socket, { mask: false });
}
