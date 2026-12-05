'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createInMemoryResponseCache } = require('../src/catalog-response-cache');

function response() {
  return {
    statusCode: 200,
    headers: {},
    body: undefined,
    set(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test('caches successful GET responses and serves cache hits', () => {
  let now = 1000;
  let nextCount = 0;
  const cache = createInMemoryResponseCache({ ttlMs: 30000, clock: () => now });
  const request = { method: 'GET', originalUrl: '/api/v1/catalog/items?page=1' };

  const first = response();
  cache(request, first, () => {
    nextCount += 1;
    first.json({ items: ['a'] });
  });
  assert.equal(first.headers['X-Cache'], 'MISS');

  const second = response();
  cache(request, second, () => { nextCount += 1; });
  assert.equal(nextCount, 1);
  assert.equal(second.headers['X-Cache'], 'HIT');
  assert.deepEqual(second.body, { items: ['a'] });
  assert.match(second.headers['Cache-Control'], /max-age=30/);
});

test('expires entries and clears cache after a mutation', () => {
  let now = 1000;
  let nextCount = 0;
  const cache = createInMemoryResponseCache({ ttlMs: 1000, clock: () => now });
  const request = { method: 'GET', url: '/api/v1/catalog/items' };
  const first = response();
  cache(request, first, () => { nextCount += 1; first.json({ value: 1 }); });

  now += 1001;
  const expired = response();
  cache(request, expired, () => { nextCount += 1; expired.json({ value: 2 }); });
  assert.equal(nextCount, 2);
  assert.deepEqual(expired.body, { value: 2 });

  cache.clear();
  assert.equal(cache.size(), 0);
});

test('does not cache non-GET requests or unsuccessful responses', () => {
  const cache = createInMemoryResponseCache();
  let nextCount = 0;
  const post = response();
  cache({ method: 'POST', url: '/api/v1/catalog/items' }, post, () => { nextCount += 1; });
  const failed = response();
  failed.statusCode = 500;
  cache({ method: 'GET', url: '/api/v1/catalog/error' }, failed, () => {
    nextCount += 1;
    failed.json({ error: true });
  });
  assert.equal(cache.size(), 0);
  assert.equal(nextCount, 2);
});
