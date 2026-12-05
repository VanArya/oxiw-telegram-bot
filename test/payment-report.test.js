'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { summarizePaymentSheets } = require('../src/payment-report');

test('summarizes payment status, revenue, tokens, and a clean transaction ledger', () => {
  const report = summarizePaymentSheets([
    ['زمان', 'تلگرام', 'نام', 'بسته', 'مبلغ', 'توکن', 'وضعیت'],
    ['t1', '101', 'الف', '۵ توکن', '۴۰٬۰۰۰', '5', 'تأیید شده'],
    ['t2', '102', 'ب', '۱۰ توکن', '80,000', '10', 'در انتظار بررسی'],
    ['t3', '103', 'پ', '۱۵ توکن', '120000', '15', 'رد شده'],
    ['t4', '104', 'ت', '۵ توکن', '40000', '5', 'در انتظار رسید'],
  ], [
    ['زمان', 'تلگرام', 'نوع', 'توکن', 'قبل', 'بعد', 'بسته', 'ردیف درخواست'],
    ['t1', '101', 'خرید توکن', '5', '0', '5', '۵ توکن', '2'],
  ]);

  assert.equal(report.totalRequests, 4);
  assert.equal(report.pendingReviewCount, 1);
  assert.equal(report.pendingReceiptCount, 1);
  assert.equal(report.approvedCount, 1);
  assert.equal(report.rejectedCount, 1);
  assert.equal(report.approvedRevenue, 40000);
  assert.equal(report.approvedTokens, 5);
  assert.equal(report.transactionCount, 1);
  assert.equal(report.transactionTokens, 5);
  assert.equal(report.reconciliationClean, true);
});

test('flags missing, duplicate, and orphan transaction references', () => {
  const report = summarizePaymentSheets([
    ['زمان', 'تلگرام', 'نام', 'بسته', 'مبلغ', 'توکن', 'وضعیت'],
    ['t1', '101', 'الف', '۵ توکن', '40000', '5', 'تأیید شده'],
    ['t2', '102', 'ب', '۱۰ توکن', '80000', '10', 'تأیید شده'],
  ], [
    ['زمان', 'تلگرام', 'نوع', 'توکن', 'قبل', 'بعد', 'بسته', 'ردیف درخواست'],
    ['t1', '101', 'خرید توکن', '5', '0', '5', '۵ توکن', '2'],
    ['t2', '101', 'خرید توکن', '5', '5', '10', '۵ توکن', '2'],
    ['t3', '999', 'خرید توکن', '3', '0', '3', '۳ توکن', '99'],
  ]);

  assert.deepEqual(report.missingLedgerRequests, [3]);
  assert.deepEqual(report.duplicateTransactionRefs, [2]);
  assert.deepEqual(report.orphanLedgerTransactions, ['99']);
  assert.equal(report.reconciliationClean, false);
});

test('rejects invalid sheet data containers', () => {
  assert.throws(() => summarizePaymentSheets({}, []), /must be arrays/);
});

test('flags transactions whose owner or token amount does not match the approved request', () => {
  const report = summarizePaymentSheets([
    ['time', 'telegram', 'name', 'package', 'amount', 'tokens', 'status'],
    ['t1', '101', 'الف', '۵ توکن', '40000', '5', 'تأیید شده'],
  ], [
    ['time', 'telegram', 'type', 'tokens', 'old', 'new', 'package', 'request row'],
    ['t1', '999', 'خرید توکن', '5', '0', '5', '۵ توکن', '2'],
  ]);
  assert.deepEqual(report.mismatchedTransactions, ['2']);
  assert.equal(report.reconciliationClean, false);
});
