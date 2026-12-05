'use strict';

const crypto = require('node:crypto');

function generateDownloadToken(randomBytes = crypto.randomBytes) {
  if (typeof randomBytes !== 'function') {
    throw new TypeError('A cryptographic random byte generator is required.');
  }
  const bytes = randomBytes(32);
  if (!Buffer.isBuffer(bytes) || bytes.length !== 32) {
    throw new TypeError('The random byte generator must return exactly 32 bytes.');
  }
  const token = bytes.toString('base64url');
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
    throw new Error('Unable to generate a valid download token.');
  }
  return token;
}

module.exports = { generateDownloadToken };
