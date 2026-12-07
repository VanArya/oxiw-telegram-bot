'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createExpiringMap } = require('../src/expiring-map');

test('expires idle entries and refreshes the inactivity window on access', () => {
  let now = 0;
  const states = createExpiringMap({ ttlMs: 100, maxEntries: 5, clock: () => now });
  states.set('user', { mode: 'search_movie' });

  now = 80;
  assert.deepEqual(states.get('user'), { mode: 'search_movie' });

  now = 179;
  assert.deepEqual(states.get('user'), { mode: 'search_movie' });

  now = 280;
  assert.equal(states.get('user'), undefined);
  assert.equal(states.size, 0);
});

test('evicts the least recently used entry when the configured capacity is reached', () => {
  let now = 0;
  const states = createExpiringMap({ ttlMs: 1000, maxEntries: 2, clock: () => now });
  states.set('first', 1).set('second', 2);
  assert.equal(states.get('first'), 1);

  now += 1;
  states.set('third', 3);

  assert.equal(states.get('second'), undefined);
  assert.equal(states.get('first'), 1);
  assert.equal(states.get('third'), 3);
  assert.equal(states.size, 2);
});

test('supports delete, clear, and invalid configuration checks', () => {
  const states = createExpiringMap({ ttlMs: 10, maxEntries: 1 });
  states.set('a', 1);
  assert.equal(states.delete('a'), true);
  states.set('b', 2);
  states.clear();
  assert.equal(states.size, 0);

  assert.throws(() => createExpiringMap({ ttlMs: 0, maxEntries: 1 }), /configuration/);
  assert.throws(() => createExpiringMap({ ttlMs: 1, maxEntries: 0 }), /configuration/);
});
