'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createCatalogSheetAdapter } = require('../src/catalog-sheet-adapter');
const { categories } = require('./fixtures/catalog-fixtures');
const {
  createFixtureMetadataProvider,
  createFixtureProvider,
  movieHeaders,
  seriesHeaders,
} = require('./fixtures/catalog-sheet-source-fixtures');
const { createCatalogContentId } = require('../src/catalog-content-identity');

const createAdapter = (provider = createFixtureProvider(), metadataProvider = createFixtureMetadataProvider()) =>
  createCatalogSheetAdapter(provider, { metadataProvider });

test('reads movie and series snapshots through the replaceable provider interface', async () => {
  const adapter = createAdapter();
  const results = await adapter.listItems();
  assert.deepEqual(
    results.map((item) => item.id).sort(),
    [
      'movie:fixture-movie-invalid-country',
      'movie:fixture-movie-ir',
      'movie:fixture-movie-unknown-country',
      'movie:fixture-movie-us',
      'series:fixture-series-ir',
      'series:fixture-series-us',
    ].sort(),
  );
  assert.equal(results.find((item) => item.id === 'series:fixture-series-ir').kind, 'series');
  assert.equal(results.find((item) => item.id === 'movie:fixture-movie-ir').kind, 'movie');
});

test('uses batch metadata capability instead of issuing one metadata read per catalog item', async () => {
  const batchCalls = [];
  const contentId = createCatalogContentId('movie', 'batch-movie');
  const metadataProvider = {
    async getContentMetadata() {
      throw new Error('single-document metadata lookup should not be used');
    },
    async getContentMetadataBatch(ids) {
      batchCalls.push([...ids]);
      return new Map(ids.map((id) => [id, {
        contentId: id,
        approvalStatus: 'approved',
        publicationStatus: 'published',
        countryIds: ['IR'],
      }]));
    },
    async listCategories() { return []; },
    async listTaxonomyTerms(type) {
      return type === 'country'
        ? [{ id: 'IR', labelFa: 'ایران', enabled: true }]
        : [];
    },
  };
  const provider = createFixtureProvider({
    'سینمایی': {
      headers: movieHeaders,
      rows: [['batch-movie', 'فیلم آزمایشی', '2024', 'IR', 'published', 'fake-file']],
    },
    'سریال': { headers: seriesHeaders, rows: [] },
  });

  const result = await createCatalogSheetAdapter(provider, { metadataProvider }).listItems();

  assert.deepEqual(batchCalls, [[contentId]]);
  assert.equal(result.length, 1);
  assert.equal(result[0].id, contentId);
});

test('uses existing Core category filters for Iranian movies and series', async () => {
  const adapter = createAdapter();
  const movieCategory = categories.find((category) => category.slug === 'iranian-movies');
  const seriesCategory = categories.find((category) => category.slug === 'iranian-series');
  assert.deepEqual(
    (await adapter.listCategoryItems(movieCategory)).map((item) => item.id),
    ['movie:fixture-movie-ir'],
  );
  assert.deepEqual(
    (await adapter.listCategoryItems(seriesCategory)).map((item) => item.id),
    ['series:fixture-series-ir'],
  );
});

test('legacy rows without country remain readable but stay out of Iranian categories', async () => {
  const legacyHeaders = ['کد سیستم', 'اسم فیلم', 'سال'];
  const legacyProvider = createFixtureProvider({
    'سینمایی': { headers: legacyHeaders, rows: [['legacy-movie-1', 'فیلم قدیمی', '2010']] },
    'سریال': { headers: seriesHeaders, rows: [] },
  });
  const adapter = createAdapter(legacyProvider);
  const movieCategory = categories.find((category) => category.slug === 'iranian-movies');
  assert.deepEqual(await adapter.listItems(), []);
  assert.deepEqual(await adapter.listCategoryItems(movieCategory), []);
});

test('missing metadata and non-public approval/publication states are excluded', async () => {
  const adapter = createAdapter();
  const results = await adapter.listItems();
  const ids = results.map((item) => item.id);
  assert.equal(ids.includes('movie:fixture-movie-draft'), false);
  assert.equal(ids.includes('movie:fixture-movie-unknown-status'), false);

  const noStatusProvider = createFixtureProvider({
    'سینمایی': {
      headers: movieHeaders.filter((header) => header !== 'وضعیت انتشار'),
      rows: [['unknown-status-movie', 'فیلم بدون وضعیت', '2020', 'IR', 'fake-file']],
    },
    'سریال': { headers: seriesHeaders, rows: [] },
  });
  assert.deepEqual(await createAdapter(noStatusProvider).listItems(), []);
});

test('legacy visibility or Sheet status cannot publish content without both metadata states', async () => {
  const provider = createFixtureProvider({
    'سینمایی': {
      headers: movieHeaders,
      rows: [['no-metadata', 'فیلم ساختگی', '2020', 'IR', 'published', 'private-file']],
    },
    'سریال': { headers: seriesHeaders, rows: [] },
  });
  const legacyVisibility = createFixtureMetadataProvider({
    [createCatalogContentId('movie', 'no-metadata')]: { visibility: 'approved' },
  });
  assert.deepEqual(await createCatalogSheetAdapter(provider, { metadataProvider: legacyVisibility }).listItems(), []);
});

test('missing required columns remain fatal while incomplete individual rows are skipped', async () => {
  const missingColumnProvider = createFixtureProvider({
    'سینمایی': { headers: ['اسم فیلم', 'وضعیت انتشار'], rows: [['فیلم', 'published']] },
    'سریال': { headers: seriesHeaders, rows: [] },
  });
  await assert.rejects(
    createAdapter(missingColumnProvider).listItems(),
    /Missing required headers in سینمایی/,
  );

  const incompleteRowProvider = createFixtureProvider({
    'سینمایی': {
      headers: movieHeaders,
      rows: [
        ['', 'عنوان ناقص', '2020', 'IR', 'published', 'private-file-id'],
        ['surviving-movie', 'فیلم معتبر', '2021', 'IR', 'published', 'fake-file'],
      ],
    },
    'سریال': { headers: seriesHeaders, rows: [] },
  });
  const metadata = createFixtureMetadataProvider({
    [createCatalogContentId('movie', 'surviving-movie')]: {
      approvalStatus: 'approved', publicationStatus: 'published', countryIds: ['IR'],
    },
  });
  const results = await createAdapter(incompleteRowProvider, metadata).listItems();
  assert.deepEqual(results.map((item) => item.id), ['movie:surviving-movie']);
  assert.equal(JSON.stringify(results).includes('عنوان ناقص'), false);
  assert.equal(JSON.stringify(results).includes('private-file-id'), false);
});


test('a malformed source row is excluded from public results without exposing source values', async () => {
  const provider = createFixtureProvider({
    'سینمایی': {
      headers: movieHeaders,
      rows: [['', 'عنوان محرمانه', '2020', 'IR', 'published', 'private-file-id']],
    },
    'سریال': { headers: seriesHeaders, rows: [] },
  });

  const results = await createAdapter(provider).listItems();
  assert.deepEqual(results, []);
  assert.equal(JSON.stringify(results).includes('عنوان محرمانه'), false);
  assert.equal(JSON.stringify(results).includes('private-file-id'), false);
});


test('country values in Sheet rows cannot supply metadata or classify content', async () => {
  const provider = createFixtureProvider({
    'سینمایی': {
      headers: movieHeaders,
      rows: [['bad-country', 'فیلم ساختگی', '2020', 'IR|ZZ', 'published', 'fake-file']],
    },
    'سریال': { headers: seriesHeaders, rows: [] },
  });
  const adapter = createAdapter(provider);
  const movieCategory = categories.find((category) => category.slug === 'iranian-movies');
  const results = await adapter.listItems();
  assert.deepEqual(results, []);
  assert.deepEqual(await adapter.listCategoryItems(movieCategory), []);
});

test('public DTOs do not expose raw rows, Telegram file IDs, or mapper internals', async () => {
  const results = await createAdapter().listItems();
  const serialized = JSON.stringify(results);
  assert.equal(serialized.includes('fake-file-'), false);
  assert.equal(serialized.includes('sourceRecord'), false);
  assert.equal(serialized.includes('mappingWarnings'), false);
  assert.equal(serialized.includes('وضعیت انتشار'), false);
});

test('a replacement provider works without changing the Core or adapter', async () => {
  let calls = 0;
  const replacementProvider = {
    async readSheet(sheetName) {
      calls += 1;
      if (sheetName === 'سینمایی') {
        return {
          headers: ['کد سیستم', 'اسم فیلم', 'وضعیت انتشار'],
          rows: [['replacement-movie', 'فیلم منبع جایگزین', 'published']],
        };
      }
      return { headers: ['کد سریال', 'اسم فیلم'], rows: [] };
    },
  };
  const result = await createAdapter(
    replacementProvider,
    createFixtureMetadataProvider({
      [createCatalogContentId('movie', 'replacement-movie')]: {
        approvalStatus: 'approved', publicationStatus: 'published',
      },
    }),
  ).listItems();
  assert.equal(calls, 2);
  assert.deepEqual(result, [{ id: 'movie:replacement-movie', kind: 'movie', title: 'فیلم منبع جایگزین', systemCode: 'replacement-movie' }]);
});

test('provider contract is checked when the adapter is created', () => {
  assert.throws(() => createCatalogSheetAdapter({}), /Provider must implement readSheet/);
});

test('public catalog adapter skips dotted episode codes from public items', async () => {
  const provider = createFixtureProvider({
    'سینمایی': { headers: movieHeaders, rows: [] },
    'سریال': {
      headers: [...seriesHeaders, 'کد سریال مادر', 'لینک تلگرام'],
      rows: [
        ['70711.01.01', 'قسمت اول', '2024', '', '', '', '70711', 'https://t.me/example/1'],
        ['70711', 'سریال والد', '2020', '2022', '', '', '', ''],
      ],
    },
  });
  const metadata = createFixtureMetadataProvider({
    [createCatalogContentId('series', '70711')]: { approvalStatus: 'approved', publicationStatus: 'published' },
  });
  const adapter = createCatalogSheetAdapter(provider, { metadataProvider: metadata });
  const results = await adapter.listItems();
  assert.equal(results.some((item) => item.id === 'series:70711.01.01'), false);
  assert.equal(results.some((item) => item.id === 'series:70711'), true);
});


test('uses سازنده from the current sheet as the authoritative producer country', async () => {
  const provider = createFixtureProvider({
    'سینمایی': {
      headers: ['کد سیستم', 'اسم فیلم', 'سال', 'سازنده', 'Telegram File ID'],
      rows: [['producer-korea', 'فیلم کره‌ای', '2024', 'کره جنوبی', 'private-file']],
    },
    'سریال': { headers: ['کد سریال', 'اسم فیلم', 'کد قسمت', 'Telegram File ID'], rows: [] },
  });
  const metadata = createFixtureMetadataProvider({
    [createCatalogContentId('movie', 'producer-korea')]: {
      approvalStatus: 'approved', publicationStatus: 'published',
      countryIds: ['IR'], genreIds: ['drama'],
    },
  });

  const results = await createAdapter(provider, metadata).listItems();
  assert.equal(results.length, 1);
  assert.deepEqual(results[0].countries, [{ id: 'KR', labelFa: 'کره جنوبی' }]);
  assert.equal(JSON.stringify(results).includes('private-file'), false);
});

test('does not fall back to legacy country metadata when the current سازنده column is blank', async () => {
  const provider = createFixtureProvider({
    'سینمایی': {
      headers: ['کد سیستم', 'اسم فیلم', 'سال', 'سازنده', 'Telegram File ID'],
      rows: [['producer-blank', 'فیلم بدون سازنده', '2024', '', 'private-file']],
    },
    'سریال': { headers: ['کد سریال', 'اسم فیلم', 'کد قسمت', 'Telegram File ID'], rows: [] },
  });
  const metadata = createFixtureMetadataProvider({
    [createCatalogContentId('movie', 'producer-blank')]: {
      approvalStatus: 'approved', publicationStatus: 'published',
      countryIds: ['IR'], genreIds: ['drama'],
    },
  });

  const results = await createAdapter(provider, metadata).listItems();
  assert.equal(results.length, 1);
  assert.equal(results[0].countries, undefined);
});


test('stale legacy country metadata cannot invalidate approval or publication for current سازنده sheets', async () => {
  const provider = createFixtureProvider({
    'سینمایی': {
      headers: ['کد سیستم', 'اسم فیلم', 'سال', 'سازنده', 'Telegram File ID'],
      rows: [['producer-egypt', 'فیلم مصری', '2024', 'مصر', 'private-file']],
    },
    'سریال': { headers: ['کد سریال', 'اسم فیلم', 'کد قسمت', 'Telegram File ID'], rows: [] },
  });
  const metadata = createFixtureMetadataProvider({
    [createCatalogContentId('movie', 'producer-egypt')]: {
      approvalStatus: 'approved', publicationStatus: 'published',
      countryIds: ['EG'], genreIds: ['drama'],
    },
  });

  const results = await createAdapter(provider, metadata).listItems();
  assert.equal(results.length, 1);
  assert.deepEqual(results[0].countries, [{ id: 'EG', labelFa: 'مصر' }]);
});


test('shares one public catalog snapshot and coalesces Firestore reads across routes', async () => {
  const baseSheets = createFixtureProvider();
  const baseMetadata = createFixtureMetadataProvider();
  const calls = {
    sheetReads: 0,
    metadataBatches: 0,
    categoryReads: 0,
    countryTaxonomyReads: 0,
    genreTaxonomyReads: 0,
  };
  const provider = {
    async readSheet(sheetName) {
      calls.sheetReads += 1;
      return baseSheets.readSheet(sheetName);
    },
  };
  const metadataProvider = {
    async getContentMetadata(contentId) {
      return baseMetadata.getContentMetadata(contentId);
    },
    async getContentMetadataBatch(contentIds) {
      calls.metadataBatches += 1;
      const entries = await Promise.all(contentIds.map(async (id) => [
        id, await baseMetadata.getContentMetadata(id),
      ]));
      return new Map(entries);
    },
    async listCategories() {
      calls.categoryReads += 1;
      return baseMetadata.listCategories();
    },
    async listTaxonomyTerms(type) {
      calls[type === 'country' ? 'countryTaxonomyReads' : 'genreTaxonomyReads'] += 1;
      return baseMetadata.listTaxonomyTerms(type);
    },
  };
  const adapter = createCatalogSheetAdapter(provider, {
    metadataProvider,
    cacheTtlMs: 60_000,
  });

  const [allItems, movieItems, categoryItems] = await Promise.all([
    adapter.listItems(),
    adapter.listItems({ all: [{ field: 'kind', op: 'eq', value: 'movie' }] }),
    adapter.listCategoryItems(categories[0]),
  ]);
  assert.ok(allItems.length > 0);
  assert.ok(movieItems.every((item) => item.kind === 'movie'));
  assert.ok(Array.isArray(categoryItems));

  await Promise.all([
    adapter.listCategories(),
    adapter.listTaxonomyTerms('country'),
    adapter.listTaxonomyTerms('genre'),
  ]);

  assert.deepEqual(calls, {
    sheetReads: 2,
    metadataBatches: 1,
    categoryReads: 1,
    countryTaxonomyReads: 1,
    genreTaxonomyReads: 1,
  });
});

test('refreshes the public snapshot after TTL expiry and explicit invalidation', async () => {
  const baseSheets = createFixtureProvider();
  const baseMetadata = createFixtureMetadataProvider();
  let now = 0;
  let sheetReads = 0;
  let metadataBatches = 0;
  const provider = {
    async readSheet(sheetName) {
      sheetReads += 1;
      return baseSheets.readSheet(sheetName);
    },
  };
  const metadataProvider = {
    async getContentMetadata(contentId) {
      return baseMetadata.getContentMetadata(contentId);
    },
    async getContentMetadataBatch(contentIds) {
      metadataBatches += 1;
      const entries = await Promise.all(contentIds.map(async (id) => [
        id, await baseMetadata.getContentMetadata(id),
      ]));
      return new Map(entries);
    },
    async listCategories() { return baseMetadata.listCategories(); },
    async listTaxonomyTerms(type) { return baseMetadata.listTaxonomyTerms(type); },
  };
  const adapter = createCatalogSheetAdapter(provider, {
    metadataProvider,
    cacheTtlMs: 100,
    clock: () => now,
  });

  await adapter.listItems();
  await adapter.listItems();
  assert.equal(sheetReads, 2);
  assert.equal(metadataBatches, 1);

  now = 101;
  await adapter.listItems();
  assert.equal(sheetReads, 4);
  assert.equal(metadataBatches, 2);

  adapter.clearCache();
  await adapter.listItems();
  assert.equal(sheetReads, 6);
  assert.equal(metadataBatches, 3);
});
