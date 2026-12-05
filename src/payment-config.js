'use strict';

function normalizeDigits(value) {
  return String(value ?? '')
    .replace(/[۰-۹]/gu, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
    .replace(/[٠-٩]/gu, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)));
}

function getPaymentDetails(env = process.env) {
  const cardNumber = normalizeDigits(env.PAYMENT_CARD_NUMBER).replace(/\D/gu, '');
  const accountHolder = String(env.PAYMENT_ACCOUNT_HOLDER ?? '')
    .replace(/[\r\n\t]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();

  if (!/^\d{16}$/.test(cardNumber) || accountHolder.length < 2 || accountHolder.length > 80) {
    return null;
  }

  return Object.freeze({ cardNumber, accountHolder });
}

function formatCardNumber(cardNumber) {
  const normalized = normalizeDigits(cardNumber).replace(/\D/gu, '');
  if (!/^\d{16}$/.test(normalized)) throw new TypeError('Invalid card number.');
  return normalized.match(/.{4}/gu).join(' ');
}

module.exports = { getPaymentDetails, formatCardNumber };
