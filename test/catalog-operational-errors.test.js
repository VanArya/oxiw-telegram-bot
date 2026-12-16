'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { classifyGoogleApiFailure } = require('../src/catalog-operational-errors');

test('classifies kebab-case Firebase and gRPC permission errors', () => {
  assert.equal(classifyGoogleApiFailure('firestore', { code: 'permission-denied' }), 'FIRESTORE_PERMISSION');
  assert.equal(classifyGoogleApiFailure('firestore', { code: 'PERMISSION_DENIED' }), 'FIRESTORE_PERMISSION');
  assert.equal(classifyGoogleApiFailure('firestore', { code: 7 }), 'FIRESTORE_PERMISSION');
  assert.equal(classifyGoogleApiFailure('firestore', { response: { status: 403 } }), 'FIRESTORE_PERMISSION');
});

test('classifies nested Google gRPC errors returned by Firebase Admin', () => {
  assert.equal(
    classifyGoogleApiFailure('firestore', { cause: { code: 7, details: 'Missing permission' } }),
    'FIRESTORE_PERMISSION',
  );
  assert.equal(
    classifyGoogleApiFailure('firestore', { errorInfo: { code: 'permission-denied' } }),
    'FIRESTORE_PERMISSION',
  );
  assert.equal(
    classifyGoogleApiFailure('firestore', { cause: { message: '7 PERMISSION_DENIED' } }),
    'FIRESTORE_PERMISSION',
  );
  assert.equal(
    classifyGoogleApiFailure('firestore', { cause: { response: { status: 403 } } }),
    'FIRESTORE_PERMISSION',
  );
});

test('classifies authentication and network statuses without exposing raw errors', () => {
  assert.equal(classifyGoogleApiFailure('firestore', { code: 'unauthenticated' }), 'FIRESTORE_AUTHENTICATION');
  assert.equal(classifyGoogleApiFailure('firestore', { code: 'deadline-exceeded' }), 'FIRESTORE_NETWORK');
  assert.equal(classifyGoogleApiFailure('firestore', { code: 'unavailable' }), 'FIRESTORE_NETWORK');
});
