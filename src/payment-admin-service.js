'use strict';

const { summarizePaymentSheets } = require('./payment-report');

const PAYMENT_SHEET = 'درخواست پرداخت!A:K';
const WALLET_SHEET = 'کیف پول!A:D';
const TRANSACTION_SHEET = 'تراکنش توکن!A:H';
const PENDING_STATUS = 'در انتظار بررسی';

function paymentError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function normalizeDigits(value) {
  const map = {
    '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4',
    '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
    '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
    '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
  };
  return String(value ?? '').replace(/[۰-۹٠-٩]/g, (digit) => map[digit])
    .replace(/[٬,،]/g, '').trim();
}

function numberValue(value) {
  const normalized = normalizeDigits(value);
  if (!normalized) return 0;
  const number = Number(normalized);
  return Number.isFinite(number) ? number : NaN;
}

function requestRecord(row, rowNumber) {
  return Object.freeze({
    rowNumber,
    requestedAt: row[0] ?? '',
    telegramId: String(row[1] ?? '').trim(),
    name: row[2] ?? '',
    packageName: row[3] ?? '',
    amount: numberValue(row[4]),
    tokenAmount: numberValue(row[5]),
    status: String(row[6] ?? '').trim(),
    receiptFileId: String(row[7] ?? '').trim(),
    trackingCode: String(row[8] ?? '').trim(),
    reviewedAt: row[9] ?? '',
    notes: row[10] ?? '',
  });
}

function rowForNumber(rows, rowNumber) {
  return Array.isArray(rows) && rowNumber >= 2 ? rows[rowNumber - 1] : undefined;
}

function hasLedgerTransaction(rows, rowNumber) {
  return (rows || []).slice(1).some((row) =>
    String(row[2] ?? '').trim() === 'خرید توکن' &&
    String(row[7] ?? '').trim() === String(rowNumber));
}

function claimError(status) {
  if (status === 'needs_review') return paymentError('PAYMENT_NEEDS_REVIEW');
  if (status === 'completed') return paymentError('PAYMENT_ALREADY_PROCESSED');
  return paymentError('PAYMENT_BUSY');
}

function createPaymentAdminService({
  sheetsProvider,
  approvalStore,
  clock = () => new Date(),
  telegramBotToken = '',
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!sheetsProvider ||
      typeof sheetsProvider.readValues !== 'function' ||
      typeof sheetsProvider.updateValues !== 'function' ||
      typeof sheetsProvider.appendValues !== 'function' ||
      !approvalStore ||
      typeof approvalStore.claim !== 'function' ||
      typeof approvalStore.markPhase !== 'function' ||
      typeof approvalStore.complete !== 'function' ||
      typeof approvalStore.completeDecision !== 'function' ||
      typeof approvalStore.markRetryable !== 'function' ||
      typeof approvalStore.markNeedsReview !== 'function' ||
      typeof clock !== 'function') {
    throw new TypeError('Payment administration dependencies are incomplete.');
  }

  async function readRequest(rowNumber) {
    if (!Number.isSafeInteger(rowNumber) || rowNumber < 2) {
      throw paymentError('PAYMENT_INVALID_REQUEST');
    }
    const rows = await sheetsProvider.readValues(PAYMENT_SHEET);
    const row = rowForNumber(rows, rowNumber);
    if (!row) throw paymentError('PAYMENT_REQUEST_NOT_FOUND');
    return { rows, row, request: requestRecord(row, rowNumber) };
  }

  async function ensureNoLegacyTransaction(rowNumber) {
    const transactions = await sheetsProvider.readValues(TRANSACTION_SHEET);
    if (hasLedgerTransaction(transactions, rowNumber)) {
      throw paymentError('PAYMENT_TRANSACTION_EXISTS');
    }
  }

  async function acquireClaim(request) {
    const claim = await approvalStore.claim({
      rowNumber: request.rowNumber,
      telegramId: request.telegramId,
      tokenAmount: request.tokenAmount,
    });
    if (claim.status !== 'claimed') throw claimError(claim.status);
  }

  async function listRequests({ status = 'pending' } = {}) {
    const rows = await sheetsProvider.readValues(PAYMENT_SHEET);
    const requests = (rows || []).slice(1)
      .map((row, index) => requestRecord(row, index + 2))
      .filter((request) => request.telegramId || request.status || request.receiptFileId);
    const filtered = status === 'all'
      ? requests
      : requests.filter((request) => request.status === (status === 'pending' ? PENDING_STATUS : status));
    filtered.sort((a, b) => b.rowNumber - a.rowNumber);
    return Object.freeze({ requests: Object.freeze(filtered) });
  }

  async function getReport() {
    const [paymentRows, transactionRows] = await Promise.all([
      sheetsProvider.readValues(PAYMENT_SHEET),
      sheetsProvider.readValues(TRANSACTION_SHEET),
    ]);
    return summarizePaymentSheets(paymentRows, transactionRows);
  }

  async function getReceiptImage({ rowNumber } = {}) {
    const { request } = await readRequest(rowNumber);
    if (!request.receiptFileId) throw paymentError('PAYMENT_RECEIPT_NOT_FOUND');
    if (!telegramBotToken || typeof fetchImpl !== 'function') {
      throw paymentError('PAYMENT_RECEIPT_PROXY_NOT_CONFIGURED');
    }

    try {
      const fileInfoResponse = await fetchImpl(
        'https://api.telegram.org/bot' + telegramBotToken +
        '/getFile?file_id=' + encodeURIComponent(request.receiptFileId),
      );
      if (!fileInfoResponse.ok) throw paymentError('PAYMENT_RECEIPT_UNAVAILABLE');
      const fileInfo = await fileInfoResponse.json();
      const filePath = fileInfo?.result?.file_path;
      if (fileInfo?.ok !== true || typeof filePath !== 'string' || !filePath ||
          filePath.startsWith('/') || filePath.includes('..')) {
        throw paymentError('PAYMENT_RECEIPT_UNAVAILABLE');
      }

      const safePath = filePath.split('/').map((part) => encodeURIComponent(part)).join('/');
      const fileResponse = await fetchImpl(
        'https://api.telegram.org/file/bot' + telegramBotToken + '/' + safePath,
      );
      if (!fileResponse.ok) throw paymentError('PAYMENT_RECEIPT_UNAVAILABLE');

      const contentType = String(fileResponse.headers?.get?.('content-type') || '').split(';')[0];
      if (!contentType.startsWith('image/')) throw paymentError('PAYMENT_RECEIPT_UNAVAILABLE');
      const contentLength = Number(fileResponse.headers?.get?.('content-length') || 0);
      if (contentLength > 8 * 1024 * 1024) throw paymentError('PAYMENT_RECEIPT_TOO_LARGE');

      const buffer = Buffer.from(await fileResponse.arrayBuffer());
      if (!buffer.length || buffer.length > 8 * 1024 * 1024) {
        throw paymentError('PAYMENT_RECEIPT_TOO_LARGE');
      }
      return Object.freeze({ buffer, contentType });
    } catch (error) {
      if (String(error?.code || '').startsWith('PAYMENT_RECEIPT_')) throw error;
      throw paymentError('PAYMENT_RECEIPT_UNAVAILABLE');
    }
  }

  async function approve({ rowNumber, adminUid } = {}) {
    const { row, request } = await readRequest(rowNumber);
    if (request.status !== PENDING_STATUS) throw paymentError('PAYMENT_ALREADY_DECIDED');
    if (!request.telegramId || !Number.isSafeInteger(request.tokenAmount) || request.tokenAmount <= 0) {
      throw paymentError('PAYMENT_INVALID_REQUEST');
    }

    await ensureNoLegacyTransaction(rowNumber);
    await acquireClaim(request);

    let claimed = true;
    let financialWriteStarted = false;
    try {
      let walletRows = await sheetsProvider.readValues(WALLET_SHEET);
      let walletIndex = (walletRows || []).findIndex((walletRow, index) =>
        index > 0 && String(walletRow[0] ?? '').trim() === request.telegramId);

      if (walletIndex < 0) {
        await sheetsProvider.appendValues(WALLET_SHEET, [[
          request.telegramId,
          request.name,
          0,
          clock(),
        ]]);
        walletRows = await sheetsProvider.readValues(WALLET_SHEET);
        walletIndex = (walletRows || []).findIndex((walletRow, index) =>
          index > 0 && String(walletRow[0] ?? '').trim() === request.telegramId);
      }
      if (walletIndex < 1) throw paymentError('PAYMENT_WALLET_NOT_FOUND');

      const walletRow = walletIndex + 1;
      const oldBalance = numberValue(walletRows[walletIndex][2]);
      if (!Number.isSafeInteger(oldBalance) || oldBalance < 0) {
        throw paymentError('PAYMENT_WALLET_INVALID');
      }
      const newBalance = oldBalance + request.tokenAmount;
      if (!Number.isSafeInteger(newBalance)) throw paymentError('PAYMENT_WALLET_INVALID');

      await approvalStore.markPhase({
        rowNumber,
        phase: 'wallet_update_started',
        oldBalance,
        newBalance,
        walletRow,
      });
      financialWriteStarted = true;

      await sheetsProvider.updateValues('کیف پول!C' + walletRow + ':D' + walletRow, [[newBalance, clock()]]);
      await approvalStore.markPhase({
        rowNumber,
        phase: 'wallet_updated',
        oldBalance,
        newBalance,
        walletRow,
      });

      await sheetsProvider.appendValues(TRANSACTION_SHEET, [[
        clock(),
        request.telegramId,
        'خرید توکن',
        request.tokenAmount,
        oldBalance,
        newBalance,
        request.packageName,
        String(rowNumber),
      ]]);
      await approvalStore.markPhase({
        rowNumber,
        phase: 'transaction_logged',
        oldBalance,
        newBalance,
        walletRow,
      });

      await sheetsProvider.updateValues('درخواست پرداخت!G' + rowNumber + ':K' + rowNumber, [[
        'تأیید شده',
        row[7] ?? '',
        row[8] ?? '',
        clock(),
        'تأیید توسط مدیر ' + String(adminUid || 'نامشخص').slice(0, 128),
      ]]);
      await approvalStore.markPhase({
        rowNumber,
        phase: 'request_updated',
        oldBalance,
        newBalance,
        walletRow,
      });

      await approvalStore.complete({ rowNumber, newBalance });
      claimed = false;
      return Object.freeze({ status: 'approved', rowNumber, newBalance });
    } catch (error) {
      if (claimed) {
        try {
          if (financialWriteStarted) {
            await approvalStore.markNeedsReview({
              rowNumber,
              phase: 'approval_failed_after_write',
              reasonCode: error?.code,
            });
          } else {
            await approvalStore.markRetryable({
              rowNumber,
              phase: 'approval_failed_before_write',
              reasonCode: error?.code,
            });
          }
        } catch {
          // The durable processing lease still prevents an automatic duplicate.
        }
      }
      throw error;
    }
  }

  async function reject({ rowNumber, adminUid } = {}) {
    const { row } = await readRequest(rowNumber);
    const request = requestRecord(row, rowNumber);
    if (request.status !== PENDING_STATUS) throw paymentError('PAYMENT_ALREADY_DECIDED');
    if (!request.telegramId || !Number.isSafeInteger(request.tokenAmount) || request.tokenAmount <= 0) {
      throw paymentError('PAYMENT_INVALID_REQUEST');
    }

    await ensureNoLegacyTransaction(rowNumber);
    await acquireClaim(request);

    let claimed = true;
    let decisionWriteStarted = false;
    try {
      await approvalStore.markPhase({ rowNumber, phase: 'rejection_started' });
      decisionWriteStarted = true;
      await sheetsProvider.updateValues('درخواست پرداخت!G' + rowNumber + ':K' + rowNumber, [[
        'رد شده',
        row[7] ?? '',
        row[8] ?? '',
        clock(),
        'رد توسط مدیر ' + String(adminUid || 'نامشخص').slice(0, 128),
      ]]);
      await approvalStore.completeDecision({ rowNumber, decision: 'rejected' });
      claimed = false;
      return Object.freeze({ status: 'rejected', rowNumber });
    } catch (error) {
      if (claimed) {
        try {
          if (decisionWriteStarted) {
            await approvalStore.markNeedsReview({
              rowNumber,
              phase: 'rejection_failed_after_write',
              reasonCode: error?.code,
            });
          } else {
            await approvalStore.markRetryable({
              rowNumber,
              phase: 'rejection_failed_before_write',
              reasonCode: error?.code,
            });
          }
        } catch {
          // The durable processing lease still prevents an automatic duplicate.
        }
      }
      throw error;
    }
  }

  return Object.freeze({ listRequests, getReport, getReceiptImage, approve, reject });
}

module.exports = {
  createPaymentAdminService,
  hasLedgerTransaction,
  normalizeDigits,
  numberValue,
  requestRecord,
};
