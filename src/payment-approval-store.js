'use strict';

const crypto = require('node:crypto');

function createFirestorePaymentApprovalStore({
  firestore,
  spreadsheetId,
  clock = () => Date.now(),
  // Shared with the download bot's wallet lock; long enough for slow Sheets calls.
  leaseMs = 600000,
  approvalsCollection = 'oxiw_payment_approvals',
  walletLocksCollection = 'oxiw_payment_wallet_locks',
} = {}) {
  if (!firestore || typeof firestore.collection !== 'function' ||
      typeof firestore.runTransaction !== 'function') {
    throw new TypeError('A Firestore-compatible transactional store is required.');
  }
  if (typeof spreadsheetId !== 'string' || !spreadsheetId.trim()) {
    throw new TypeError('A spreadsheet ID is required.');
  }
  if (typeof clock !== 'function' || !Number.isSafeInteger(leaseMs) || leaseMs < 1000) {
    throw new TypeError('Invalid payment approval clock or lease duration.');
  }

  const approvals = firestore.collection(approvalsCollection);
  const walletLocks = firestore.collection(walletLocksCollection);
  const approvalKeyFor = (rowNumber) =>
    crypto.createHash('sha256').update(`${spreadsheetId}:payment:${rowNumber}`).digest('hex');
  const userKeyFor = (telegramId) =>
    crypto.createHash('sha256').update(String(telegramId)).digest('hex');

  async function claim({ rowNumber, telegramId, tokenAmount }) {
    if (!Number.isSafeInteger(rowNumber) || rowNumber < 2 ||
        typeof telegramId !== 'string' || !telegramId.trim() ||
        !Number.isSafeInteger(tokenAmount) || tokenAmount <= 0) {
      throw new TypeError('Invalid payment approval identity or amount.');
    }

    const approvalKey = approvalKeyFor(rowNumber);
    const approvalRef = approvals.doc(approvalKey);
    const userLockRef = walletLocks.doc(userKeyFor(telegramId));
    const now = clock();

    return firestore.runTransaction(async (transaction) => {
      const approvalSnapshot = await transaction.get(approvalRef);
      const lockSnapshot = await transaction.get(userLockRef);
      const current = approvalSnapshot.exists ? approvalSnapshot.data() : null;

      if (current?.status === 'completed') {
        return { status: 'completed', approvalKey, decision: current.decision || 'approved' };
      }
      if (current?.status === 'needs_review') {
        return { status: 'needs_review', approvalKey, phase: current.phase };
      }
      if (current?.status === 'processing') {
        if (Number(current.leaseExpiresAtMs) > now) {
          return { status: 'processing', approvalKey };
        }
        transaction.update(approvalRef, {
          status: 'needs_review',
          phase: 'lease_expired',
          updatedAtMs: now,
        });
        if (lockSnapshot.exists && lockSnapshot.data().approvalKey === approvalKey) {
          transaction.delete(userLockRef);
        }
        return { status: 'needs_review', approvalKey, phase: 'lease_expired' };
      }

      if (lockSnapshot.exists) {
        const lock = lockSnapshot.data();
        if (lock.approvalKey !== approvalKey) {
          if (Number(lock.leaseExpiresAtMs) > now) {
            return { status: 'wallet_busy', approvalKey };
          }
          const previousRef = approvals.doc(lock.approvalKey);
          const previousSnapshot = await transaction.get(previousRef);
          if (previousSnapshot.exists && previousSnapshot.data().status === 'processing') {
            transaction.update(previousRef, {
              status: 'needs_review',
              phase: 'lease_expired',
              updatedAtMs: now,
            });
          }
          transaction.delete(userLockRef);
        }
      }

      const leaseExpiresAtMs = now + leaseMs;
      transaction.set(approvalRef, {
        approvalKey,
        rowNumber,
        telegramIdHash: userKeyFor(telegramId),
        tokenAmount,
        status: 'processing',
        phase: 'claimed',
        createdAtMs: current?.createdAtMs || now,
        updatedAtMs: now,
        leaseExpiresAtMs,
      }, { merge: true });
      transaction.set(userLockRef, {
        approvalKey,
        leaseExpiresAtMs,
        updatedAtMs: now,
      }, { merge: true });
      return { status: 'claimed', approvalKey };
    });
  }

  async function updateState(rowNumber, patch, { releaseLock = false } = {}) {
    const approvalKey = approvalKeyFor(rowNumber);
    const approvalRef = approvals.doc(approvalKey);
    const approvalSnapshot = await firestore.runTransaction(async (transaction) => {
      const requestSnapshot = await transaction.get(approvalRef);
      if (!requestSnapshot.exists) throw new Error('Payment approval claim does not exist.');
      const current = requestSnapshot.data();
      if (current.status !== 'processing') {
        throw new Error('Payment approval is not in processing state.');
      }

      const lockRef = walletLocks.doc(current.telegramIdHash);
      const lockSnapshot = await transaction.get(lockRef);
      const now = clock();
      const next = { ...patch, updatedAtMs: now };
      if (patch.status === 'processing' || !patch.status) {
        next.leaseExpiresAtMs = now + leaseMs;
      }
      transaction.update(approvalRef, next);

      if (lockSnapshot.exists && lockSnapshot.data().approvalKey === approvalKey) {
        if (releaseLock) transaction.delete(lockRef);
        else if (next.leaseExpiresAtMs) {
          transaction.update(lockRef, {
            leaseExpiresAtMs: next.leaseExpiresAtMs,
            updatedAtMs: now,
          });
        }
      }
      return { ...current, ...next };
    });
    return approvalSnapshot;
  }

  return Object.freeze({
    claim,
    async checkAccess() {
      await firestore.runTransaction(async (transaction) => {
        await transaction.get(approvals.doc('__health_check__'));
      });
      return true;
    },
    async markPhase({ rowNumber, phase, oldBalance, newBalance, walletRow, transactionRow }) {
      if (typeof phase !== 'string' || !/^[a-z0-9_]{1,60}$/i.test(phase)) {
        throw new TypeError('Invalid payment approval phase.');
      }
      const patch = { phase };
      if (Number.isFinite(oldBalance)) patch.oldBalance = oldBalance;
      if (Number.isFinite(newBalance)) patch.newBalance = newBalance;
      if (Number.isSafeInteger(walletRow) && walletRow > 0) patch.walletRow = walletRow;
      if (Number.isSafeInteger(transactionRow) && transactionRow > 0) patch.transactionRow = transactionRow;
      return updateState(rowNumber, patch);
    },
    async complete({ rowNumber, newBalance }) {
      if (!Number.isFinite(newBalance)) throw new TypeError('A final wallet balance is required.');
      return updateState(rowNumber, {
        status: 'completed',
        decision: 'approved',
        phase: 'completed',
        newBalance,
        completedAtMs: clock(),
      }, { releaseLock: true });
    },
    async completeDecision({ rowNumber, decision }) {
      if (!['approved', 'rejected'].includes(decision)) {
        throw new TypeError('Invalid payment decision.');
      }
      return updateState(rowNumber, {
        status: 'completed',
        decision,
        phase: 'completed',
        completedAtMs: clock(),
      }, { releaseLock: true });
    },
    async markRetryable({ rowNumber, phase = 'pre_write_failed', reasonCode }) {
      return updateState(rowNumber, {
        status: 'retryable',
        phase,
        ...(typeof reasonCode === 'string' ? { reasonCode: reasonCode.slice(0, 60) } : {}),
      }, { releaseLock: true });
    },
    async markNeedsReview({ rowNumber, phase = 'manual_review_required', reasonCode }) {
      return updateState(rowNumber, {
        status: 'needs_review',
        phase,
        ...(typeof reasonCode === 'string' ? { reasonCode: reasonCode.slice(0, 60) } : {}),
      }, { releaseLock: true });
    },
  });
}

module.exports = { createFirestorePaymentApprovalStore };
