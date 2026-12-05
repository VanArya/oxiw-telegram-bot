'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { searchCatalogItems, normalizeSearchText } = require('../src/catalog-core');

const items = [
  { id: 'movie:1', title: 'فیلم ایرانی ساختگی' },
  { id: 'movie:2', title: 'فیلم کره‌ای' },
  { id: 'series:1', title: 'سریال خارجی' },
  { id: 'private:1', title: 'private', telegramFileId: 'never-search-this' },
];

test('normalizes Arabic/Persian letter variants, ZWNJ, and whitespace', () => {
  assert.equal(normalizeSearchText('فيلم  ايراني'), normalizeSearchText('فیلم ایرانی'));
  assert.equal(normalizeSearchText('کره‌ای'), normalizeSearchText('کره ای'));
});

test('searches titles only and does not search internal identifiers or file references', () => {
  assert.deepEqual(searchCatalogItems(items, 'فیلم').map((item) => item.id), ['movie:1', 'movie:2']);
  assert.deepEqual(searchCatalogItems(items, 'never-search-this'), []);
  assert.deepEqual(searchCatalogItems(items, 'private:1'), []);
});

test('rejects invalid search inputs and non-array item collections', () => {
  assert.throws(() => searchCatalogItems(items, ''), /Search query/);
  assert.throws(() => searchCatalogItems(items, 'x'.repeat(101)), /Search query/);
  assert.throws(() => searchCatalogItems({}, 'film'), /Items must be an array/);
});
