'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createTelegramPublicIdentityHandler } = require('../src/telegram-public-identity');

function responseRecorder() {
  return {
    statusCode: 200,
    headers: {},
    body: undefined,
    set(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  };
}

test('returns only the public bot username and caches the Telegram result', async () => {
  let calls = 0;
  let clock = 1000;
  const handler = createTelegramPublicIdentityHandler({
    botToken: 'secret-token-that-must-not-be-returned',
    now: () => clock,
    fetchImpl: async (url) => {
      calls += 1;
      assert.match(url, /\/getMe$/);
      assert.match(url, /secret-token-that-must-not-be-returned/);
      return {
        ok: true,
        async json() {
          return { ok: true, result: { id: 123, is_bot: true, first_name: 'OXIW', username: 'OXIWMainBot' } };
        },
      };
    },
  });

  const first = responseRecorder();
  await handler({}, first);
  assert.equal(first.statusCode, 200);
  assert.deepEqual(first.body, { username: 'OXIWMainBot' });
  assert.equal(JSON.stringify(first.body).includes('secret-token'), false);

  clock += 1000;
  const second = responseRecorder();
  await handler({}, second);
  assert.deepEqual(second.body, { username: 'OXIWMainBot' });
  assert.equal(calls, 1);
  assert.equal(first.headers['Cache-Control'], 'public, max-age=3600');
});

test('fails closed without exposing Telegram errors or credentials', async () => {
  const handler = createTelegramPublicIdentityHandler({
    botToken: 'secret-token',
    fetchImpl: async () => { throw new Error('secret-token upstream detail'); },
  });
  const response = responseRecorder();
  await handler({}, response);
  assert.equal(response.statusCode, 503);
  assert.deepEqual(response.body, { status: 'unavailable' });
  assert.equal(JSON.stringify(response.body).includes('secret-token'), false);
});

test('does not accept an invalid username from Telegram', async () => {
  const handler = createTelegramPublicIdentityHandler({
    botToken: 'secret-token',
    fetchImpl: async () => ({
      ok: true,
      async json() { return { ok: true, result: { username: 'not a valid username' } }; },
    }),
  });
  const response = responseRecorder();
  await handler({}, response);
  assert.equal(response.statusCode, 503);
  assert.deepEqual(response.body, { status: 'unavailable' });
});
