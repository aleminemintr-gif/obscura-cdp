import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { CDPClient, waitForEvent } from '../src/cdp.js';
import { acceptWebSocket } from '../src/ws.js';

/** A CDP server that answers a fixed set of methods and can emit events. */
function fakeCDP() {
  const server = http.createServer();
  const state = { received: [], sockets: [] };
  server.on('upgrade', (req, socket) => {
    const ws = acceptWebSocket(req, socket);
    state.sockets.push(ws);
    ws.on('message', (buffer) => {
      const message = JSON.parse(buffer.toString());
      state.received.push(message);
      if (message.method === 'Slow.method') return; // never answers
      if (message.method === 'Broken.method') {
        ws.send(JSON.stringify({ id: message.id, error: { code: -1, message: 'nope' } }));
        return;
      }
      if (message.method === 'Emit.event') {
        ws.send(JSON.stringify({ id: message.id, result: {} }));
        ws.send(JSON.stringify({ method: 'Page.loadEventFired', params: { timestamp: 1 } }));
        return;
      }
      ws.send(JSON.stringify({ id: message.id, result: { echo: message.params, method: message.method } }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ url: `ws://127.0.0.1:${port}/devtools/page/1`, server, state });
    });
  });
}

test('a request resolves with the matching response', async () => {
  const fake = await fakeCDP();
  const client = await CDPClient.connect(fake.url);
  const result = await client.send('Page.navigate', { url: 'https://example.test' });
  client.close();
  fake.server.close();
  assert.equal(result.method, 'Page.navigate');
  assert.equal(result.echo.url, 'https://example.test');
  assert.equal(fake.state.received.length, 1);
});

test('a CDP error rejects the promise', async () => {
  const fake = await fakeCDP();
  const client = await CDPClient.connect(fake.url);
  await assert.rejects(client.send('Broken.method'), /nope/);
  client.close();
  fake.server.close();
});

test('events are dispatched to handlers', async () => {
  const fake = await fakeCDP();
  const client = await CDPClient.connect(fake.url);
  const event = waitForEvent(client, 'Page.loadEventFired', 2000);
  await client.send('Emit.event');
  const params = await event;
  client.close();
  fake.server.close();
  assert.equal(params.timestamp, 1);
});

test('a request that never answers times out', async () => {
  const fake = await fakeCDP();
  const client = await CDPClient.connect(fake.url);
  await assert.rejects(client.send('Slow.method', {}, { timeoutMs: 100 }), /timed out/);
  client.close();
  fake.server.close();
});

test('closing the connection rejects everything still waiting', async () => {
  const fake = await fakeCDP();
  const client = await CDPClient.connect(fake.url);
  const pending = client.send('Slow.method');
  setTimeout(() => client.close(), 50);
  await assert.rejects(pending, /closed/);
  fake.server.close();
});

test('a handler that throws does not break the session', async () => {
  const fake = await fakeCDP();
  const client = await CDPClient.connect(fake.url);
  client.on('Page.loadEventFired', () => {
    throw new Error('handler bug');
  });
  const event = waitForEvent(client, 'Page.loadEventFired', 2000);
  await client.send('Emit.event');
  await event;
  const after = await client.send('Page.navigate', {});
  client.close();
  fake.server.close();
  assert.equal(after.method, 'Page.navigate');
});

test('connecting to a port with nothing on it fails cleanly', async () => {
  await assert.rejects(CDPClient.connect('ws://127.0.0.1:1/devtools/page/1', { connectTimeoutMs: 500 }));
});
