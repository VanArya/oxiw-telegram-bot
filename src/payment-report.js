'use strict';

function numberValue(value) {
  const normalized = String(value ?? '')
    .replace(/[۰-۹]/gu, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
    .replace(/[٠-٩]/gu, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/[٬,]/gu, '')
    .trim();
  const number = Number(normalized);
  return Number.isFinite(number) ? number : 0;
}

function summarizePaymentSheets(paymentRows, transactionRows) {
  if (!Array.isArray(paymentRows) || !Array.isArray(transactionRows)) {
    throw new TypeError('Payment and transaction sheet rows must be arrays.');
  }

  const requests = paymentRows.slice(1).map((row, index) => ({
    rowNumber: index + 2,
    telegramId: String(row?.[1] ?? '').trim(),
    amount: numberValue(row?.[4]),
    tokenAmount: numberValue(row?.[5]),
    status: String(row?.[6] ?? '').trim(),
  }));

  const approved = requests.filter((request) => request.status === 'تأیید شده');
  const pending = requests.filter((request) => request.status === 'در انتظار بررسی');
  const pendingReceipt = requests.filter((request) => request.status === 'در انتظار رسید');
  const rejected = requests.filter((request) => request.status === 'رد شده');
  const approvedByRow = new Map(approved.map((request) => [String(request.rowNumber), request]));

  const purchaseTransactions = transactionRows.slice(1)
    .filter((row) => String(row?.[2] ?? '').trim() === 'خرید توکن')
    .map((row) => ({
      telegramId: String(row?.[1] ?? '').trim(),
      tokenAmount: numberValue(row?.[3]),
      requestRow: String(row?.[7] ?? '').trim(),
    }));

  const transactionCounts = new Map();
  for (const transaction of purchaseTransactions) {
    if (!transaction.requestRow) continue;
    transactionCounts.set(
      transaction.requestRow,
      (transactionCounts.get(transaction.requestRow) || 0) + 1,
    );
  }

  const missingLedgerRequests = approved
    .filter((request) => !transactionCounts.has(String(request.rowNumber)))
    .map((request) => request.rowNumber);
  const mismatchedTransactions = purchaseTransactions
    .filter((transaction) => {
      const request = approvedByRow.get(transaction.requestRow);
      return request && (
        request.telegramId !== transaction.telegramId ||
        request.tokenAmount !== transaction.tokenAmount
      );
    })
    .map((transaction) => transaction.requestRow);
  const mismatchedTransactions = purchaseTransactions
    .filter((transaction) => {
      const request = approvedByRow.get(transaction.requestRow);
      return request && (
        request.telegramId !== transaction.telegramId ||
        request.tokenAmount !== transaction.tokenAmount
      );
    })
    .map((transaction) => transaction.requestRow);
  const duplicateTransactionRefs = [...transactionCounts.entries()]
    .filter(([, count]) => count > 1)
    .map(([requestRow]) => Number(requestRow))
    .filter(Number.isSafeInteger);
  const orphanLedgerTransactions = purchaseTransactions
    .filter((transaction) => !approvedByRow.has(transaction.requestRow))
    .map((transaction) => transaction.requestRow)
    .filter(Boolean);

  const approvedTokens = approved.reduce((sum, request) => sum + request.tokenAmount, 0);
  const transactionTokens = purchaseTransactions
    .reduce((sum, transaction) => sum + transaction.tokenAmount, 0);
  const reconciliationClean = missingLedgerRequests.length === 0 &&
    duplicateTransactionRefs.length === 0 &&
    orphanLedgerTransactions.length === 0 &&
    mismatchedTransactions.length === 0 &&
    mismatchedTransactions.length === 0 &&
    approvedTokens === transactionTokens &&
    approved.length === purchaseTransactions.length;

  return Object.freeze({
    totalRequests: requests.length,
    pendingReviewCount: pending.length,
    pendingReceiptCount: pendingReceipt.length,
    approvedCount: approved.length,
    rejectedCount: rejected.length,
    approvedRevenue: approved.reduce((sum, request) => sum + request.amount, 0),
    approvedTokens,
    transactionCount: purchaseTransactions.length,
    transactionTokens,
    missingLedgerRequests: Object.freeze(missingLedgerRequests),
    duplicateTransactionRefs: Object.freeze(duplicateTransactionRefs),
    orphanLedgerTransactions: Object.freeze(orphanLedgerTransactions),
    mismatchedTransactions: Object.freeze(mismatchedTransactions),
    reconciliationClean,
  });
}

module.exports = { summarizePaymentSheets, numberValue };
