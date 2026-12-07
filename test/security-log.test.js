'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { logSafeError } = require('../security');

test('logs only safe error class, bounded gRPC code and stage', () => {
  const error = new Error('do not log credentials or request contents');
  error.code = 7;
  let actual;
  logSafeError({ error: (_event, details) => { actual = details; } }, 'readiness failed', error, {
    stage: 'firestore_access',
  });
  assert.deepEqual(actual, { name: 'Error', code: 7, stage: 'firestore_access' });
  assert.equal(JSON.stringify(actual).includes('credentials'), false);
});

test('omits invalid stage labels and out-of-range numeric codes', () => {
  const error = new Error('private');
  error.code = 999;
  let actual;
  logSafeError({ error: (_event, details) => { actual = details; } }, 'readiness failed', error, {
    stage: 'private value',
  });
  assert.deepEqual(actual, { name: 'Error' });
});
