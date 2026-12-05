'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const test = require('node:test');
const { createGoogleSheetsCatalogProvider } = require('../src/google-sheets-catalog-provider');

test('maps catalog reads and writes by header name when the live column order changes', async () => {
  const headers = ['Telegram File ID', 'سال', 'اسم فیلم', 'سازنده', 'کد سیستم'];
  const values = {
    "'سینمایی'": [
      headers,
      ['private-file-id', '2021', 'عنوان قدیمی', 'ایران', 'M-100'],
    ],
  };
  const writes = [];
  const columnIndex = (letters) => [...letters].reduce(
    (value, letter) => value * 26 + letter.charCodeAt(0) - 64, 0,
  ) - 1;
  const client = {
    spreadsheets: {
      values: {
        async get({ range }) {
          return { data: { values: values[range] || [] } };
        },
        async batchUpdate({ requestBody }) {
          writes.push(...requestBody.data);
          for (const entry of requestBody.data) {
            const match = /!([A-Z]+)(\d+)$/.exec(entry.range);
            values["'سینمایی'"][Number(match[2]) - 1][columnIndex(match[1])] = entry.values[0][0];
          }
          return { data: {} };
        },
        async append(args) {
          values["'سینمایی'"].push(args.requestBody.values[0]);
          return { data: { updates: { updatedRange: "'سینمایی'!A3:E3" } } };
        },
      },
    },
  };
  const provider = createGoogleSheetsCatalogProvider({
    sheetsClient: client,
    spreadsheetId: 'synthetic-spreadsheet-id',
  });

  const snapshot = await provider.readSheet('سینمایی');
  const record = Object.fromEntries(headers.map((header, index) => [header, snapshot.rows[0][index] ?? '']));
  const expectedVersion = crypto.createHash('sha256')
    .update(JSON.stringify(record)).digest('base64url');

  await provider.updateCatalogRow({
    sheetName: 'سینمایی',
    systemCode: 'M-100',
    expectedVersion,
    fields: { 'اسم فیلم': 'عنوان ویرایش‌شده', 'سازنده': 'کره جنوبی' },
  });
  assert.equal(values["'سینمایی'"][1][2], 'عنوان ویرایش‌شده');
  assert.equal(values["'سینمایی'"][1][3], 'کره جنوبی');
  assert.equal(values["'سینمایی'"][1][0], 'private-file-id');
  assert.equal(writes.length, 2);

  const created = await provider.createCatalogRow({
    sheetName: 'سینمایی',
    fields: {
      'کد سیستم': 'M-101',
      'اسم فیلم': 'عنوان جدید',
      'سازنده': 'ژاپن',
      'سال': '2024',
      'Telegram File ID': 'another-private-file-id',
    },
  });
  assert.deepEqual(values["'سینمایی'"][2], [
    'another-private-file-id', '2024', 'عنوان جدید', 'ژاپن', 'M-101',
  ]);
  assert.equal(created.record['کد سیستم'], 'M-101');
});
