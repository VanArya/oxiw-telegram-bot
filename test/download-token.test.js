'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { generateDownloadToken } = require('../src/download-token');

test('generates 256-bit URL-safe download tokens accepted by Telegram start parameters', () => {
  const tokens = new Set();
  for (let index = 0; index < 1000; index += 1) {
    const token = generateDownloadToken();
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    tokens.add(token);
  }
  assert.equal(tokens.size, 1000);
});

test('rejects a non-cryptographic or malformed byte generator', () => {
  assert.throws(() => generateDownloadToken(null), /cryptographic/);
  assert.throws(() => generateDownloadToken(() => Buffer.from('short')), /32 bytes/);
});
