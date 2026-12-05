'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { getPaymentDetails, formatCardNumber } = require('../src/payment-config');

test('requires a complete 16-digit card number and account holder name', () => {
  assert.equal(getPaymentDetails({}), null);
  assert.equal(getPaymentDetails({
    PAYMENT_CARD_NUMBER: '6037 99',
    PAYMENT_ACCOUNT_HOLDER: 'نام صاحب حساب',
  }), null);
  assert.equal(getPaymentDetails({
    PAYMENT_CARD_NUMBER: '6037991234567890',
    PAYMENT_ACCOUNT_HOLDER: '',
  }), null);
});

test('normalizes Persian digits and formats the card number for payment instructions', () => {
  const details = getPaymentDetails({
    PAYMENT_CARD_NUMBER: '۶۰۳۷-۹۹۱۲-۳۴۵۶-۷۸۹۰',
    PAYMENT_ACCOUNT_HOLDER: '  نام   صاحب حساب  ',
  });
  assert.deepEqual(details, {
    cardNumber: '6037991234567890',
    accountHolder: 'نام صاحب حساب',
  });
  assert.equal(formatCardNumber(details.cardNumber), '6037 9912 3456 7890');
});
