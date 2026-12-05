'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createPaymentAdminService } = require('../src/payment-admin-service');

function makeSheets({ payments, wallet, transactions, failRequestUpdate = false }) {
  const state = {
    payments: structuredClone(payments),
    wallet: structuredClone(wallet),
    transactions: structuredClone(transactions),
  };
  const calls = [];
  return {
    state,
    calls,
    async readValues(range) {
      calls.push({ kind: 'read', range });
      if (range.startsWith('درخواست پرداخت!')) return structuredClone(state.payments);
      if (range.startsWith('کیف پول!')) return structuredClone(state.wallet);
      if (range.startsWith('تراکنش توکن!')) return structuredClone(state.transactions);
      throw new Error('unknown range');
    },
    async updateValues(range, values) {
      calls.push({ kind: 'update', range, values: structuredClone(values) });
      if (range.startsWith('کیف پول!C')) {
        const rowNumber = Number(/C(\d+)/.exec(range)[1]);
        state.wallet[rowNumber - 1][2] = values[0][0];
        state.wallet[rowNumber - 1][3] = values[0][1];
      } else if (range.startsWith('درخواست پرداخت!G')) {
        if (failRequestUpdate) throw new Error('synthetic update failure');
        const rowNumber = Number(/G(\d+)/.exec(range)[1]);
        state.payments[rowNumber - 1].splice(6, 5, ...values[0]);
      }
    },
    async appendValues(range, values) {
      calls.push({ kind: 'append', range, values: structuredClone(values) });
      if (range.startsWith('کیف پول!')) state.wallet.push(...structuredClone(values));
      else if (range.startsWith('تراکنش توکن!')) state.transactions.push(...structuredClone(values));
      else throw new Error('unknown range');
    },
  };
}

function makeStore() {
  const calls = [];
  return {
    calls,
    async claim() { calls.push('claim'); return { status: 'claimed' }; },
    async markPhase(value) { calls.push({ phase: value.phase }); },
    async complete(value) { calls.push({ complete: value }); },
    async completeDecision(value) { calls.push({ decision: value }); },
    async markRetryable(value) { calls.push({ retryable: value.phase }); },
    async markNeedsReview(value) { calls.push({ review: value.phase }); },
  };
}

const payments = [
  ['time', 'telegram', 'name', 'package', 'amount', 'tokens', 'status', 'receipt', 'tracking', 'reviewed', 'notes'],
  ['2026-12-05', '12345', 'Neo', 'بسته ۵ توکن', '۴۰٬۰۰۰', '۵', 'در انتظار بررسی', 'receipt-file-id', 'track-123', '', ''],
];
const wallet = [
  ['telegram', 'name', 'balance', 'updatedAt'],
  ['12345', 'Neo', '2', ''],
];
const transactions = [
  ['time', 'telegram', 'type', 'tokens', 'old', 'new', 'package', 'requestRow'],
];

test('lists pending payment requests with receipt and package details', async () => {
  const sheets = makeSheets({ payments, wallet, transactions });
  const service = createPaymentAdminService({ sheetsProvider: sheets, approvalStore: makeStore() });
  const result = await service.listRequests();
  assert.equal(result.requests.length, 1);
  assert.equal(result.requests[0].rowNumber, 2);
  assert.equal(result.requests[0].tokenAmount, 5);
  assert.equal(result.requests[0].amount, 40000);
  assert.equal(result.requests[0].receiptFileId, 'receipt-file-id');
});

test('approves a request exactly once and updates wallet, ledger, and request status', async () => {
  const sheets = makeSheets({ payments, wallet, transactions });
  const store = makeStore();
  const service = createPaymentAdminService({ sheetsProvider: sheets, approvalStore: store, clock: () => 'now' });
  const result = await service.approve({ rowNumber: 2, adminUid: 'owner-1' });
  assert.equal(result.status, 'approved');
  assert.equal(result.newBalance, 7);
  assert.equal(sheets.state.wallet[1][2], 7);
  assert.equal(sheets.state.transactions.length, 2);
  assert.equal(sheets.state.transactions[1][2], 'خرید توکن');
  assert.equal(sheets.state.payments[1][6], 'تأیید شده');
  assert.ok(store.calls.some((call) => call.complete));
});

test('blocks a legacy transaction before a second wallet credit', async () => {
  const legacy = [...transactions, ['date', '12345', 'خرید توکن', 5, 2, 7, 'بسته', '2']];
  const sheets = makeSheets({ payments, wallet, transactions: legacy });
  const store = makeStore();
  const service = createPaymentAdminService({ sheetsProvider: sheets, approvalStore: store });
  await assert.rejects(service.approve({ rowNumber: 2 }), (error) => error.code === 'PAYMENT_TRANSACTION_EXISTS');
  assert.equal(sheets.state.wallet[1][2], '2');
  assert.equal(store.calls.includes('claim'), false);
});

test('rejects a request without changing the wallet balance', async () => {
  const sheets = makeSheets({ payments, wallet, transactions });
  const store = makeStore();
  const service = createPaymentAdminService({ sheetsProvider: sheets, approvalStore: store });
  const result = await service.reject({ rowNumber: 2, adminUid: 'owner-1' });
  assert.equal(result.status, 'rejected');
  assert.equal(sheets.state.payments[1][6], 'رد شده');
  assert.equal(sheets.state.wallet[1][2], '2');
  assert.ok(store.calls.some((call) => call.decision));
});

test('moves ambiguous partial approvals to manual review', async () => {
  const sheets = makeSheets({ payments, wallet, transactions, failRequestUpdate: true });
  const store = makeStore();
  const service = createPaymentAdminService({ sheetsProvider: sheets, approvalStore: store });
  await assert.rejects(service.approve({ rowNumber: 2 }));
  assert.equal(sheets.state.wallet[1][2], 7);
  assert.ok(store.calls.some((call) => call.review === 'approval_failed_after_write'));
});

test('proxies receipt images server-side without exposing the bot token to the UI', async () => {
  const sheets = makeSheets({ payments, wallet, transactions });
  const urls = [];
  const service = createPaymentAdminService({
    sheetsProvider: sheets,
    approvalStore: makeStore(),
    telegramBotToken: 'server-only-token',
    fetchImpl: async (url) => {
      urls.push(url);
      if (url.includes('/getFile?')) {
        return {
          ok: true,
          async json() { return { ok: true, result: { file_path: 'photos/receipt.jpg' } }; },
        };
      }
      return {
        ok: true,
        headers: { get(name) { return name === 'content-type' ? 'image/jpeg' : '4'; } },
        async arrayBuffer() { return Uint8Array.from([1, 2, 3, 4]).buffer; },
      };
    },
  });
  const result = await service.getReceiptImage({ rowNumber: 2 });
  assert.equal(result.contentType, 'image/jpeg');
  assert.deepEqual([...result.buffer], [1, 2, 3, 4]);
  assert.equal(urls.length, 2);
  assert.ok(urls[0].includes('server-only-token'));
  assert.ok(urls[1].includes('server-only-token'));
});

test('fails closed when receipt proxy credentials are not configured', async () => {
  const sheets = makeSheets({ payments, wallet, transactions });
  const service = createPaymentAdminService({
    sheetsProvider: sheets,
    approvalStore: makeStore(),
  });
  await assert.rejects(
    service.getReceiptImage({ rowNumber: 2 }),
    (error) => error.code === 'PAYMENT_RECEIPT_PROXY_NOT_CONFIGURED',
  );
});

test('rejects unsafe Telegram file paths', async () => {
  const sheets = makeSheets({ payments, wallet, transactions });
  const service = createPaymentAdminService({
    sheetsProvider: sheets,
    approvalStore: makeStore(),
    telegramBotToken: 'server-only-token',
    fetchImpl: async () => ({
      ok: true,
      async json() { return { ok: true, result: { file_path: '../secrets' } }; },
    }),
  });
  await assert.rejects(
    service.getReceiptImage({ rowNumber: 2 }),
    (error) => error.code === 'PAYMENT_RECEIPT_UNAVAILABLE',
  );
});
