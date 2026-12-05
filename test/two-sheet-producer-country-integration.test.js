'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const { createCatalogApi } = require('../src/catalog-api');
const { createCatalogContentId } = require('../src/catalog-content-identity');
const { createFixtureMetadataProvider } = require('./fixtures/catalog-sheet-source-fixtures');

const movieHeaders = [
  'اسم فیلم', 'نوع', 'سازنده', 'ژانر', 'کد سیستم', 'سال', 'بازیگران',
  'خلاصه داستان', 'امتیاز', 'زبان', 'پیشنهادی', 'لینک تریلر',
  'پوستر فیلم', 'شناسه URL', 'Telegram File ID',
];
const seriesHeaders = [
  'اسم فیلم', 'نوع', 'سازنده', 'ژانر', 'کد سریال', 'کد قسمت',
  'سال شروع', 'سال پایان', 'تعداد فصل و قسمت', 'بازیگران',
  'خلاصه داستان', 'امتیاز', 'زبان', 'پیشنهادی', 'لینک تریلر',
  'پوستر فیلم', 'شناسه URL', 'Telegram File ID',
];
const row = (headers, values) => headers.map((header) => values[header] ?? '');

async function withApiServer(options, run) {
  const server = http.createServer(createCatalogApi(options));
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    if (server.listening) await new Promise((resolve, reject) =>
      server.close((error) => error ? reject(error) : resolve()));
  }
}

async function getJson(baseUrl, query = '') {
  const response = await fetch(`${baseUrl}/api/v1/catalog/items${query}`);
  return { response, body: await response.json() };
}

function options() {
  const movieRows = [
    row(movieHeaders, {
      'اسم فیلم': 'فیلم ایرانی نمونه', 'نوع': 'سینمایی', 'سازنده': 'ایران',
      'ژانر': 'درام', 'کد سیستم': 'M-100', 'سال': '2024',
      'Telegram File ID': 'private-movie-ir',
    }),
    row(movieHeaders, {
      'اسم فیلم': 'فیلم کره‌ای نمونه', 'نوع': 'سینمایی', 'سازنده': 'کره جنوبی',
      'ژانر': 'درام', 'کد سیستم': 'M-200', 'سال': '2023',
      'Telegram File ID': 'private-movie-kr',
    }),
  ];
  const seriesRows = [
    row(seriesHeaders, {
      'اسم فیلم': 'سریال ایرانی نمونه', 'نوع': 'سریال', 'سازنده': 'ایران',
      'ژانر': 'درام', 'کد سریال': '70711', 'سال شروع': '2022',
      'سال پایان': '2024', 'تعداد فصل و قسمت': '۲ فصل',
    }),
    row(seriesHeaders, {
      'اسم فیلم': 'سریال آمریکایی نمونه', 'نوع': 'سریال', 'سازنده': 'آمریکا',
      'ژانر': 'درام', 'کد سریال': '80808', 'سال شروع': '2021',
      'سال پایان': '2024', 'تعداد فصل و قسمت': '۳ فصل',
    }),
    row(seriesHeaders, {
      'اسم فیلم': 'قسمت خصوصی که نباید در کاتالوگ باشد', 'نوع': 'قسمت',
      'سازنده': 'آمریکا', 'کد سریال': '80808', 'کد قسمت': '80808.01.01',
      'Telegram File ID': 'private-episode-file',
    }),
  ];
  const provider = {
    async readSheet(sheetName) {
      if (sheetName === 'سینمایی') return { headers: movieHeaders, rows: movieRows };
      if (sheetName === 'سریال') return { headers: seriesHeaders, rows: seriesRows };
      throw new TypeError('Unknown sheet.');
    },
  };
  const metadataProvider = createFixtureMetadataProvider({
    [createCatalogContentId('movie', 'M-100')]: {
      approvalStatus: 'approved', publicationStatus: 'published', countryIds: ['IR'], genreIds: ['drama'],
    },
    // Deliberately stale country metadata: the current sheet's سازنده column wins.
    [createCatalogContentId('movie', 'M-200')]: {
      approvalStatus: 'approved', publicationStatus: 'published', countryIds: ['IR'], genreIds: ['drama'],
    },
    [createCatalogContentId('series', '70711')]: {
      approvalStatus: 'approved', publicationStatus: 'published', countryIds: ['IR'], genreIds: ['drama'],
    },
    [createCatalogContentId('series', '80808')]: {
      approvalStatus: 'approved', publicationStatus: 'published', countryIds: ['IR'], genreIds: ['drama'],
    },
  });
  return { provider, metadataProvider };
}

test('current two-sheet schema classifies Iranian and foreign movies and series by سازنده', async () => {
  await withApiServer(options(), async (baseUrl) => {
    const iranian = await getJson(baseUrl, '?origin=iranian');
    assert.equal(iranian.response.status, 200);
    assert.deepEqual(iranian.body.data.map((item) => item.id), [
      'movie:M-100', 'series:70711',
    ]);
    assert.deepEqual(iranian.body.data.map((item) => item.countries[0].id), ['IR', 'IR']);

    const foreign = await getJson(baseUrl, '?origin=foreign');
    assert.equal(foreign.response.status, 200);
    assert.deepEqual(foreign.body.data.map((item) => item.id), [
      'movie:M-200', 'series:80808',
    ]);
    assert.deepEqual(foreign.body.data.map((item) => item.countries[0].id), ['KR', 'US']);
    assert.deepEqual(foreign.body.data[0].countries, [{ id: 'KR', labelFa: 'کره جنوبی' }]);
    assert.deepEqual(foreign.body.data[1].countries, [{ id: 'US', labelFa: 'آمریکا' }]);
  });
});

test('current two-sheet schema supports combined kind, country, category, and normalized title search', async () => {
  await withApiServer(options(), async (baseUrl) => {
    const series = await getJson(baseUrl, '?kind=series&countryId=US');
    assert.equal(series.response.status, 200);
    assert.deepEqual(series.body.data.map((item) => item.id), ['series:80808']);

    const category = await getJson(baseUrl, '?category=iranian-series');
    assert.equal(category.response.status, 200);
    assert.deepEqual(category.body.data.map((item) => item.id), ['series:70711']);

    const search = await getJson(baseUrl, '?q=فيلم%20کره%20ای&countryId=KR');
    assert.equal(search.response.status, 200);
    assert.deepEqual(search.body.data.map((item) => item.id), ['movie:M-200']);

    const all = await getJson(baseUrl);
    assert.equal(all.body.meta.total, 4);
    assert.equal(all.body.data.some((item) => item.title.includes('قسمت خصوصی')), false);
    assert.equal(JSON.stringify(all.body).includes('private-'), false);
  });
});
