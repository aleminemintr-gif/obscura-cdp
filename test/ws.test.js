import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeFrames, encodeFrame, OPCODE } from '../src/ws.js';

test('a short masked frame round-trips', () => {
  const frame = encodeFrame('hello');
  assert.equal(frame[0] & 0x0f, OPCODE.TEXT);
  assert.equal(frame[1] & 0x80, 0x80, 'client frames are masked');
  const { frames, rest } = decodeFrames(frame);
  assert.equal(rest.length, 0);
  assert.equal(frames[0].payload.toString(), 'hello');
  assert.equal(frames[0].fin, true);
});

test('an unmasked frame round-trips (server to client)', () => {
  const frame = encodeFrame('from the server', { mask: false });
  const { frames } = decodeFrames(frame);
  assert.equal(frames[0].payload.toString(), 'from the server');
});

test('the 126-byte length form is used past 125 bytes', () => {
  const payload = 'x'.repeat(300);
  const frame = encodeFrame(payload);
  assert.equal(frame[1] & 0x7f, 126);
  const { frames } = decodeFrames(frame);
  assert.equal(frames[0].payload.length, 300);
});

test('the 64-bit length form is used past 65535 bytes', () => {
  const payload = 'y'.repeat(70000);
  const frame = encodeFrame(payload, { mask: false });
  assert.equal(frame[1] & 0x7f, 127);
  const { frames } = decodeFrames(frame);
  assert.equal(frames[0].payload.length, 70000);
});

test('a partial frame yields no frame and keeps the rest', () => {
  const frame = encodeFrame('incomplete');
  const { frames, rest } = decodeFrames(frame.subarray(0, 6));
  assert.equal(frames.length, 0);
  assert.equal(rest.length, 6);
});

test('two frames in one buffer are both decoded', () => {
  const buffer = Buffer.concat([encodeFrame('one'), encodeFrame('two')]);
  const { frames, rest } = decodeFrames(buffer);
  assert.deepEqual(frames.map((f) => f.payload.toString()), ['one', 'two']);
  assert.equal(rest.length, 0);
});

test('utf-8 payloads survive the round trip', () => {
  const text = 'مرحبا بالعالم — naïve ✓';
  const { frames } = decodeFrames(encodeFrame(text));
  assert.equal(frames[0].payload.toString('utf8'), text);
});

test('binary frames keep their opcode', () => {
  const data = Buffer.from([1, 2, 3, 4, 5]);
  const { frames } = decodeFrames(encodeFrame(data, { opcode: OPCODE.BINARY }));
  assert.equal(frames[0].opcode, OPCODE.BINARY);
  assert.deepEqual([...frames[0].payload], [1, 2, 3, 4, 5]);
});

test('an empty payload is a valid frame', () => {
  const { frames } = decodeFrames(encodeFrame(''));
  assert.equal(frames[0].payload.length, 0);
});
