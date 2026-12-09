'use strict';

function createPaymentFirestoreOptions({ env = process.env, keyFile } = {}) {
  if (!env || typeof env !== 'object' || Array.isArray(env)) {
    throw new TypeError('A valid Firestore environment is required.');
  }
  if (typeof keyFile !== 'string' || !keyFile.trim()) {
    throw new TypeError('A Firestore credential file path is required.');
  }

  const projectId = env.PAYMENT_FIRESTORE_PROJECT_ID || env.CATALOG_GCP_PROJECT_ID;
  const databaseId = env.PAYMENT_FIRESTORE_DATABASE_ID || env.CATALOG_FIRESTORE_DATABASE_ID;
  return Object.freeze({
    keyFilename: keyFile,
    ...(typeof projectId === 'string' && projectId.trim() ? { projectId: projectId.trim() } : {}),
    ...(typeof databaseId === 'string' && databaseId.trim() ? { databaseId: databaseId.trim() } : {}),
  });
}

module.exports = { createPaymentFirestoreOptions };
