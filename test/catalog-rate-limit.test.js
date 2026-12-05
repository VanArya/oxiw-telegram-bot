'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createInMemoryRateLimiter } = require('../src/catalog-rate-limit');

function createResponse() {
  return {
    headers: {},
    set(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test('limits requests per client IP and returns retry headers', () => {
  let now = 10000;
  const limiter = createInMemoryRateLimiter({
    windowMs: 60000,
    maxRequests: 2,
    clock: () => now,
  });
  const request = { ip: '192.0.2.10' };
  let nextCount = 0;

  const first = createResponse();
  limiter(request, first, () => { nextCount += 1; });
  const second = createResponse();
  limiter(request, second, () => { nextCount += 1; });
  const third = createResponse();
  limiter(request, third, () => { nextCount += 1; });

  assert.equal(nextCount, 2);
  assert.equal(third.statusCode, 429);
  assert.equal(third.body.error.code, 'RATE_LIMITED');
  assert.equal(third.headers['RateLimit-Remaining'], '0');
  assert.equal(third.headers['Retry-After'], '60');

  now += 60001;
  const afterReset = createResponse();
  limiter(request, afterReset, () => { nextCount += 1; });
  assert.equal(nextCount, 3);
});

test('isolates clients and supports custom key generation', () => {
  const limiter = createInMemoryRateLimiter({
    maxRequests: 1,
    keyGenerator: (request) => request.clientId,
  });
  const first = createResponse();
  const second = createResponse();
  limiter({ clientId: 'a' }, first, () => {});
  limiter({ clientId: 'b' }, second, () => {});
  assert.equal(first.statusCode, undefined);
  assert.equal(second.statusCode, undefined);
});

test('rejects invalid limiter configuration', () => {
  assert.throws(() => createInMemoryRateLimiter({ maxRequests: 0 }), /Invalid rate limiter/);
});
