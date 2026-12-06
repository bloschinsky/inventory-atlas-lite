import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Sha256, TEXT_HASH_CHUNK, sha256Text } from '../shared/sha256.js';
import { withSourceKeys } from '../shared/importPhotoSources.js';

/*
  The plain JavaScript SHA-256 behind the identity of Base64 photo sources, which must work where the
  browser has no crypto.subtle (plain HTTP on a trusted network), and the bounded way withSourceKeys
  uses it: one text at a time, in pieces, stopped at once when its preview is obsolete.
*/
const nodeHex = data => createHash('sha256').update(data).digest('hex');

test('the digest is the standard SHA-256 at every padding boundary and however the bytes are fed', () => {
  for (const length of [0, 1, 3, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 129, 1000, 4096 + 17]) {
    const bytes = Uint8Array.from({ length }, (_value, index) => (index * 31 + length) % 256);
    assert.equal(new Sha256().update(bytes).hex(), nodeHex(bytes), `length ${length}`);
    // Fed in uneven pieces, the result is the same.
    const pieces = new Sha256();
    for (let start = 0, size = 1; start < length; start += size, size = (size * 3) % 70 + 1) pieces.update(bytes.subarray(start, start + size));
    assert.equal(pieces.hex(), nodeHex(bytes), `pieces of ${length}`);
  }
  assert.equal(new Sha256().update(new TextEncoder().encode('abc')).hex(), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('a text is hashed in bounded pieces as its UTF-8 bytes, without crypto.subtle', async () => {
  const crypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  // As in a browser outside a secure context: crypto.subtle does not exist.
  Object.defineProperty(globalThis, 'crypto', { value: {}, configurable: true });
  try {
    const long = `${'QUJD'.repeat(TEXT_HASH_CHUNK / 2)}=`;
    let pauses = 0;
    assert.equal(await sha256Text(long, { pause: async () => { pauses += 1; } }), nodeHex(long));
    assert.equal(pauses, 3);
    // A surrogate pair across a piece boundary is never split.
    const emoji = `${'a'.repeat(TEXT_HASH_CHUNK - 1)}\u{1F4F7}b`;
    assert.equal(await sha256Text(emoji), nodeHex(emoji));
    assert.equal(await sha256Text(''), nodeHex(''));
  } finally {
    Object.defineProperty(globalThis, 'crypto', crypto);
  }
});

const base64Source = (text, filename) => ({ kind: 'base64', base64: text, mimeType: 'image/png', filename, key: null });

test('source keys are computed one text at a time, and a stopped run reads nothing more', async () => {
  const texts = ['A', 'B', 'C'].map(letter => letter.repeat(TEXT_HASH_CHUNK * 2));
  const sources = [[base64Source(texts[0], 'a.png'), { kind: 'url', url: 'https://cdn.example.com/x.jpg', key: 'url:https://cdn.example.com/x.jpg' }],
    [base64Source(texts[1], 'b.png'), base64Source(texts[2], 'c.png')]];
  // Each pause is held until the test releases it, so the run is observed between its pieces.
  const encoded = [];
  const encode = TextEncoder.prototype.encode;
  TextEncoder.prototype.encode = function (text) {
    encoded.push(text[0]);
    return encode.call(this, text);
  };
  try {
    let release;
    let paused = 0;
    let stop = false;
    const pause = () => new Promise(resolve => { paused += 1; release = resolve; });
    const run = withSourceKeys(sources, { pause, stopped: () => stop });
    const step = async () => {
      const before = paused;
      release();
      while (paused === before) await new Promise(resolve => setImmediate(resolve));
    };
    await new Promise(resolve => setImmediate(resolve));
    // Only the first piece of the first text has been read: nothing runs alongside it.
    assert.deepEqual(encoded, ['A']);
    await step();
    await step();
    assert.deepEqual(encoded, ['A', 'A', 'B']);
    // Stopped: the run ends with null at its next piece and reads no more.
    stop = true;
    release();
    assert.equal(await run, null);
    assert.deepEqual(encoded, ['A', 'A', 'B']);

    // Not stopped, it completes every key with the standard digest.
    const keyed = await withSourceKeys(sources, { pause: async () => {} });
    assert.equal(keyed[0][0].key, `base64:image/png:"a.png":${nodeHex(texts[0])}`);
    assert.equal(keyed[0][1].occurrence, 'url:https://cdn.example.com/x.jpg#0');
    assert.equal(keyed[1][1].key, `base64:image/png:"c.png":${nodeHex(texts[2])}`);
  } finally {
    TextEncoder.prototype.encode = encode;
  }
});
