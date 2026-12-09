'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createFirestorePaymentApprovalStore } = require('../src/payment-approval-store');

class FakeFirestore {
  constructor() { this.documents = new Map(); }
  collection(name) {
    return {
      doc: (id) => ({ path: `${name}/${id}`, id, collectionName: name }),
    };
  }
  async runTransaction(callback) {
    const tx = {
      get: async (ref) => {
        this.lastReadDocumentId = ref.id;
        const value = this.documents.get(ref.path);
        return { exists: value !== undefined, data: () => value && structuredClone(value) };
      },
      set: (ref, value, options = {}) => {
        const previous = this.documents.get(ref.path) || {};
        this.documents.set(ref.path, options.merge ? { ...previous, ...structuredClone(value) } : structuredClone(value));
      },
      update: (ref, value) => {
        const previous = this.documents.get(ref.path);
        if (!previous) throw new Error('document missing');
        this.documents.set(ref.path, { ...previous, ...structuredClone(value) });
      },
      delete: (ref) => this.documents.delete(ref.path),
    };
    return callback(tx);
  }
}

test('claims a payment once and treats completed retries as already processed', async () => {
  const firestore = new FakeFirestore();
  const store = createFirestorePaymentApprovalStore({
    firestore, spreadsheetId: 'sheet-1', clock: () => 10000,
  });
  const input = { rowNumber: 12, telegramId: 'user-1', tokenAmount: 10 };
  assert.equal((await store.claim(input)).status, 'claimed');
  assert.equal((await store.claim(input)).status, 'processing');
  await store.markPhase({ rowNumber: 12, phase: 'wallet_updated', oldBalance: 0, newBalance: 10 });
  await store.complete({ rowNumber: 12, newBalance: 10 });
  assert.equal((await store.claim(input)).status, 'completed');
});

test('serializes approvals for the same wallet across different request rows', async () => {
  const firestore = new FakeFirestore();
  const store = createFirestorePaymentApprovalStore({
    firestore, spreadsheetId: 'sheet-1', clock: () => 20000,
  });
  assert.equal((await store.claim({ rowNumber: 12, telegramId: 'user-1', tokenAmount: 10 })).status, 'claimed');
  assert.equal((await store.claim({ rowNumber: 13, telegramId: 'user-1', tokenAmount: 5 })).status, 'wallet_busy');
  await store.markRetryable({ rowNumber: 12 });
  assert.equal((await store.claim({ rowNumber: 13, telegramId: 'user-1', tokenAmount: 5 })).status, 'claimed');
});

test('does not automatically retry an approval after its processing lease expires', async () => {
  const firestore = new FakeFirestore();
  let now = 30000;
  const store = createFirestorePaymentApprovalStore({
    firestore, spreadsheetId: 'sheet-1', clock: () => now, leaseMs: 1000,
  });
  const input = { rowNumber: 12, telegramId: 'user-1', tokenAmount: 10 };
  assert.equal((await store.claim(input)).status, 'claimed');
  now += 1001;
  const retry = await store.claim(input);
  assert.equal(retry.status, 'needs_review');
  assert.equal(retry.phase, 'lease_expired');
});

test('requires a valid spreadsheet identity and positive token amount', async () => {
  const store = createFirestorePaymentApprovalStore({
    firestore: new FakeFirestore(), spreadsheetId: 'sheet-1',
  });
  await assert.rejects(store.claim({ rowNumber: 1, telegramId: 'user-1', tokenAmount: 10 }), /Invalid payment approval/);
  await assert.rejects(store.claim({ rowNumber: 12, telegramId: 'user-1', tokenAmount: 0 }), /Invalid payment approval/);
});

test('serializes a rejection decision against any later approval of the same request', async () => {
  const firestore = new FakeFirestore();
  const store = createFirestorePaymentApprovalStore({
    firestore, spreadsheetId: 'sheet-1', clock: () => 40000,
  });
  const input = { rowNumber: 14, telegramId: 'user-2', tokenAmount: 5 };
  assert.equal((await store.claim(input)).status, 'claimed');
  await store.completeDecision({ rowNumber: 14, decision: 'rejected' });
  const retry = await store.claim(input);
  assert.equal(retry.status, 'completed');
  assert.equal(retry.decision, 'rejected');
});

test('keeps the shared wallet lock active for ten minutes by default', async () => {
  const firestore = new FakeFirestore();
  let now = 50000;
  const store = createFirestorePaymentApprovalStore({
    firestore, spreadsheetId: 'sheet-1', clock: () => now,
  });
  const input = { rowNumber: 20, telegramId: 'user-20', tokenAmount: 1 };
  assert.equal((await store.claim(input)).status, 'claimed');
  now += 120001;
  assert.equal((await store.claim(input)).status, 'processing');
  now += 480000;
  assert.equal((await store.claim(input)).status, 'needs_review');
});

test('provides a read-only Firestore readiness probe', async () => {
  const firestore = new FakeFirestore();
  const store = createFirestorePaymentApprovalStore({
    firestore, spreadsheetId: 'sheet-1',
  });
  assert.equal(await store.checkAccess(), true);
  assert.equal(firestore.lastReadDocumentId, 'health_check');
  assert.equal(
    [...firestore.documents.keys()].some((key) => key.startsWith('oxiw_payment_approvals/')),
    false
  );
});
