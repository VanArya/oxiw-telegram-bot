'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createPaymentFirestoreOptions } = require('../src/firestore-client-options');

test('uses the payment-specific Firestore target when explicitly configured', () => {
  const options = createPaymentFirestoreOptions({
    keyFile: '/secrets/service-account.json',
    env: {
      PAYMENT_FIRESTORE_PROJECT_ID: 'payment-project-123',
      PAYMENT_FIRESTORE_DATABASE_ID: 'payments',
      CATALOG_GCP_PROJECT_ID: 'catalog-project-123',
      CATALOG_FIRESTORE_DATABASE_ID: 'catalog',
    },
  });
  assert.deepEqual(options, {
    keyFilename: '/secrets/service-account.json',
    projectId: 'payment-project-123',
    databaseId: 'payments',
  });
});

test('falls back to the shared Catalog Core Firestore target', () => {
  const options = createPaymentFirestoreOptions({
    keyFile: '/secrets/service-account.json',
    env: {
      CATALOG_GCP_PROJECT_ID: 'catalog-project-123',
      CATALOG_FIRESTORE_DATABASE_ID: 'catalog',
    },
  });
  assert.deepEqual(options, {
    keyFilename: '/secrets/service-account.json',
    projectId: 'catalog-project-123',
    databaseId: 'catalog',
  });
});

test('preserves SDK defaults when no project or database is supplied', () => {
  const options = createPaymentFirestoreOptions({
    keyFile: '/secrets/service-account.json',
    env: {},
  });
  assert.deepEqual(options, { keyFilename: '/secrets/service-account.json' });
});

test('rejects invalid environment and missing credential path', () => {
  assert.throws(() => createPaymentFirestoreOptions({ env: null, keyFile: '/key.json' }));
  assert.throws(() => createPaymentFirestoreOptions({ env: {}, keyFile: '' }));
});
