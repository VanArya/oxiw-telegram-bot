'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const { createCatalogApi } = require('../src/catalog-api');
const { categories } = require('./fixtures/catalog-fixtures');
const { PRODUCER_COUNTRIES } = require('../src/catalog-producer-country');
const {
  createFixtureMetadataProvider,
  createFixtureProvider,
  movieHeaders,
} = require('./fixtures/catalog-sheet-source-fixtures');

async function withApiServer(options, run) {
  const server = http.createServer(createCatalogApi(options));
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address();
    await run(`http://127.0.0.1:${port}`);
  } finally {
    if (server.listening) {
      await new Promise((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
    }
  }
}

async function jsonResponse(url, options) {
  const response = await fetch(url, options);
  return { response, body: await response.json() };
}

const options = () => ({
  provider: createFixtureProvider(),
  categories,
  metadataProvider: createFixtureMetadataProvider(),
});

test('lists only public fixture DTOs with supported filters and bounded pagination', async () => {
  await withApiServer(options(), async (baseUrl) => {
    const { response, body } = await jsonResponse(
      `${baseUrl}/api/v1/catalog/items?kind=movie&countryId=IR&page=1&pageSize=1`,
    );
    assert.equal(response.status, 200);
    assert.deepEqual(body.data.map((item) => item.id), ['movie:fixture-movie-ir']);
    assert.deepEqual(body.meta, {
      page: 1,
      pageSize: 1,
      total: 1,
      filtersApplied: { kind: 'movie', countryId: 'IR' },
    });
  });
});

test('reuses taxonomy reads between filter validation and catalog projection', async () => {
  const baseMetadata = createFixtureMetadataProvider();
  const calls = { country: 0, genre: 0 };
  const metadataProvider = {
    ...baseMetadata,
    async listTaxonomyTerms(type) {
      calls[type] += 1;
      return baseMetadata.listTaxonomyTerms(type);
    },
  };
  await withApiServer({ ...options(), metadataProvider }, async (baseUrl) => {
    const result = await jsonResponse(baseUrl + '/api/v1/catalog/items');
    assert.equal(result.response.status, 200);
  });
  assert.deepEqual(calls, { country: 1, genre: 1 });
});

test('public catalog remains available when one source row is malformed', async () => {
  const baseProvider = createFixtureProvider();
  const provider = {
    async readSheet(sheetName) {
      const snapshot = await baseProvider.readSheet(sheetName);
      if (sheetName === 'سینمایی') {
        const invalidValues = {
          'کد سیستم': '',
          'اسم فیلم': 'ردیف ناقص',
          'سال': '2026',
          'کشور سازنده': 'IR',
          'وضعیت انتشار': 'published',
          'Telegram File ID': 'private-file-id',
        };
        snapshot.rows.unshift(movieHeaders.map((header) => invalidValues[header] ?? ''));
      }
      return snapshot;
    },
  };

  await withApiServer({ ...options(), provider }, async (baseUrl) => {
    const { response, body } = await jsonResponse(baseUrl + '/api/v1/catalog/items');
    assert.equal(response.status, 200);
    assert.equal(body.meta.total, 6);
    assert.equal(body.data.some((item) => item.title === 'ردیف ناقص'), false);
    assert.equal(body.data.some((item) => item.id === 'movie:fixture-movie-ir'), true);
    assert.equal(JSON.stringify(body).includes('private-file-id'), false);
  });
});

test('rejects invalid and not-yet-supported filters without running them', async () => {
  await withApiServer(options(), async (baseUrl) => {
    for (const [query, expectedCode] of [
      ['kind=film', 'INVALID_FILTER'],
      ['countryId=ZZ', 'INVALID_FILTER'],
      ['year=1700', 'INVALID_FILTER'],
      ['kind=series&year=2020', 'INVALID_FILTER'],
      ['genreId=missing', 'INVALID_FILTER'],
      ['unknown=value', 'INVALID_FILTER'],
      ['kind=movie&kind=series', 'INVALID_FILTER'],
    ]) {
      const { response, body } = await jsonResponse(
        `${baseUrl}/api/v1/catalog/items?${query}`,
      );
      assert.equal(response.status, 400, query);
      assert.equal(body.error.code, expectedCode, query);
      assert.equal(typeof body.error.requestId, 'string');
    }
  });
});

test('ignores common analytics tracking parameters while preserving supported filters', async () => {
  await withApiServer(options(), async (baseUrl) => {
    const result = await jsonResponse(
      `${baseUrl}/api/v1/catalog/items?page=1&utm_source=browser&utm_medium=referral&gclid=tracking-token`,
    );
    assert.equal(result.response.status, 200);
    assert.equal(result.body.meta.page, 1);
    assert.equal(result.body.meta.total, 6);
  });
});

test('logs unsupported query parameter names without logging their values', async () => {
  const originalWarn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    await withApiServer(options(), async (baseUrl) => {
      const result = await jsonResponse(`${baseUrl}/api/v1/catalog/items?unexpectedKey=do-not-log-this-value`);
      assert.equal(result.response.status, 400);
      assert.equal(result.body.error.code, 'INVALID_FILTER');
    });
  } finally {
    console.warn = originalWarn;
  }
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /unsupported_query_parameters/);
  assert.match(warnings[0], /unexpectedKey/);
  assert.doesNotMatch(warnings[0], /do-not-log-this-value/);
});

test('projects allowlisted source metadata without exposing Telegram file IDs', async () => {
  const baseProvider = createFixtureProvider();
  const extraHeaders = [
    'بازیگران', 'خلاصه داستان', 'زبان', 'لینک تریلر',
    'پوستر فیلم', 'شناسه URL', 'امتیاز', 'پیشنهادی',
  ];
  const provider = {
    async readSheet(sheetName) {
      const snapshot = await baseProvider.readSheet(sheetName);
      const codeHeader = sheetName === 'سینمایی' ? 'کد سیستم' : 'کد سریال';
      const codeIndex = snapshot.headers.indexOf(codeHeader);
      return {
        headers: [...snapshot.headers, ...extraHeaders],
        rows: snapshot.rows.map((row) => {
          const isTarget = String(row[codeIndex] || '') === 'fixture-movie-ir';
          return [
            ...row,
            ...(isTarget ? [
              'بازیگر نمونه',
              'خلاصه داستان نمونه',
              'فارسی',
              'https://example.test/trailer',
              'https://example.test/poster.webp',
              'film-sample',
              '8.6',
              'بله',
            ] : ['', '', '', '', '', '', '', '']),
          ];
        }),
      };
    },
  };

  await withApiServer({ ...options(), provider }, async (baseUrl) => {
    const result = await jsonResponse(`${baseUrl}/api/v1/catalog/items?q=فیلم%20ایرانی`);
    assert.equal(result.response.status, 200);
    const item = result.body.data.find((entry) => entry.id === 'movie:fixture-movie-ir');
    assert.ok(item);
    assert.equal(item.systemCode, 'fixture-movie-ir');
    assert.equal(item.actors, 'بازیگر نمونه');
    assert.equal(item.summary, 'خلاصه داستان نمونه');
    assert.equal(item.language, 'فارسی');
    assert.equal(item.trailerUrl, 'https://example.test/trailer');
    assert.equal(item.posterUrl, 'https://example.test/poster.webp');
    assert.equal(item.urlId, 'film-sample');
    assert.equal(item.rating, 8.6);
    assert.equal(item.suggested, true);

    const codeSearch = await jsonResponse(`${baseUrl}/api/v1/catalog/items?q=fixture-movie-ir`);
    assert.deepEqual(codeSearch.body.data.map((entry) => entry.id), ['movie:fixture-movie-ir']);

    const actorSearch = await jsonResponse(`${baseUrl}/api/v1/catalog/items?q=بازیگر%20نمونه`);
    assert.deepEqual(actorSearch.body.data.map((entry) => entry.id), ['movie:fixture-movie-ir']);

    assert.equal(JSON.stringify(result.body).includes('fake-file-movie'), false);
  });
});

test('sorts public catalog results by rating with missing ratings last', async () => {
  const baseProvider = createFixtureProvider();
  const ratings = {
    'fixture-movie-ir': '7.5',
    'fixture-movie-us': '9.0',
    'fixture-movie-unknown-country': '8.5',
    'fixture-movie-invalid-country': '8.5',
    'fixture-series-ir': '9.5',
    'fixture-series-us': '8.5',
  };
  const provider = {
    async readSheet(sheetName) {
      const snapshot = await baseProvider.readSheet(sheetName);
      const codeHeader = sheetName === 'سینمایی' ? 'کد سیستم' : 'کد سریال';
      const codeIndex = snapshot.headers.indexOf(codeHeader);
      return {
        headers: [...snapshot.headers, 'امتیاز'],
        rows: snapshot.rows.map((row) => [
          ...row,
          ratings[String(row[codeIndex] || '')] || '',
        ]),
      };
    },
  };

  await withApiServer({ ...options(), provider }, async (baseUrl) => {
    const result = await jsonResponse(`${baseUrl}/api/v1/catalog/items?sort=rating_desc&page=1&pageSize=10`);
    assert.equal(result.response.status, 200);
    assert.deepEqual(result.body.data.map((item) => item.id), [
      'series:fixture-series-ir',
      'movie:fixture-movie-us',
      'movie:fixture-movie-invalid-country',
      'movie:fixture-movie-unknown-country',
      'series:fixture-series-us',
      'movie:fixture-movie-ir',
    ]);
    assert.deepEqual(result.body.meta.filtersApplied, { sort: 'rating_desc' });

    const unsupported = await jsonResponse(`${baseUrl}/api/v1/catalog/items?sort=popular`);
    assert.equal(unsupported.response.status, 400);
    assert.equal(unsupported.body.error.code, 'INVALID_FILTER');
  });
});

test('validates pagination and caps page size', async () => {
  await withApiServer(options(), async (baseUrl) => {
    const invalid = await jsonResponse(`${baseUrl}/api/v1/catalog/items?page=0`);
    assert.equal(invalid.response.status, 400);
    assert.equal(invalid.body.error.code, 'INVALID_PAGINATION');

    const tooLarge = await jsonResponse(`${baseUrl}/api/v1/catalog/items?pageSize=101`);
    assert.equal(tooLarge.response.status, 400);
    assert.equal(tooLarge.body.error.code, 'INVALID_PAGINATION');

    const secondPage = await jsonResponse(`${baseUrl}/api/v1/catalog/items?page=2&pageSize=2`);
    assert.equal(secondPage.response.status, 200);
    assert.equal(secondPage.body.meta.total, 6);
    assert.equal(secondPage.body.data.length, 2);
  });
});

test('details return published content but hide unpublished and unknown IDs identically', async () => {
  await withApiServer(options(), async (baseUrl) => {
    const found = await jsonResponse(`${baseUrl}/api/v1/catalog/items/series:fixture-series-ir`);
    assert.equal(found.response.status, 200);
    assert.equal(found.body.data.kind, 'series');

    const unpublished = await jsonResponse(`${baseUrl}/api/v1/catalog/items/movie:fixture-movie-draft`);
    const unknown = await jsonResponse(`${baseUrl}/api/v1/catalog/items/no-such-content`);
    assert.equal(unpublished.response.status, 404);
    assert.equal(unknown.response.status, 404);
    assert.equal(unpublished.body.error.code, 'NOT_FOUND');
    assert.equal(unknown.body.error.code, 'NOT_FOUND');
    assert.equal(unpublished.body.error.message, unknown.body.error.message);
  });
});

test('serves data-driven Iranian categories and only implemented taxonomy terms', async () => {
  await withApiServer(options(), async (baseUrl) => {
    const categoryResult = await jsonResponse(`${baseUrl}/api/v1/catalog/categories`);
    assert.equal(categoryResult.response.status, 200);
    assert.deepEqual(categoryResult.body.data.map((item) => item.slug), [
      'iranian-movies', 'iranian-series', 'foreign-movies', 'foreign-series',
    ]);

    const taxonomies = await jsonResponse(`${baseUrl}/api/v1/catalog/taxonomies`);
    assert.equal(taxonomies.response.status, 200);
    assert.deepEqual(taxonomies.body.meta.availableTypes, ['country', 'genre']);
    assert.deepEqual(taxonomies.body.data.country.map((term) => term.id), ['IR', 'US', 'KR', 'JP', 'IN', 'EG', 'ES']);
    assert.deepEqual(taxonomies.body.data.country.map((term) => term.labelFa), ['ایران', 'آمریکا', 'کره جنوبی', 'ژاپن', 'هند', 'مصر', 'اسپانیا']);
    assert.deepEqual(taxonomies.body.data.genre.map((term) => term.id), ['drama', 'comedy']);
  });
});

test('never serializes source rows, file IDs, secrets, or provider errors', async () => {
  await withApiServer(options(), async (baseUrl) => {
    const list = await jsonResponse(`${baseUrl}/api/v1/catalog/items`);
    const detail = await jsonResponse(`${baseUrl}/api/v1/catalog/items/movie:fixture-movie-ir`);
    const serialized = JSON.stringify([list.body, detail.body]);
    for (const forbidden of ['fake-file-', 'sourceRecord', 'Telegram File ID', 'token']) {
      assert.equal(serialized.includes(forbidden), false, forbidden);
    }
  });

  const throwingProvider = {
    async readSheet() {
      throw new Error('private credential detail');
    },
  };
  await withApiServer({ provider: throwingProvider, categories }, async (baseUrl) => {
    const { response, body } = await jsonResponse(`${baseUrl}/api/v1/catalog/items`);
    assert.equal(response.status, 500);
    assert.equal(body.error.code, 'INTERNAL_ERROR');
    assert.equal(JSON.stringify(body).includes('private credential detail'), false);
    assert.equal(JSON.stringify(body).includes('stack'), false);
  });
});

test('exposes no write or download operations', async () => {
  await withApiServer(options(), async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/v1/catalog/items`, { method: 'POST' });
    assert.equal(response.status, 404);
    const body = await response.json();
    assert.equal(body.error.code, 'NOT_FOUND');
  });
});


function producerCountryApiOptions({ activeCountryIds } = {}) {
  const rows = PRODUCER_COUNTRIES.map((country, index) => [
    `origin-${country.id}`,
    `عنوان ${country.labelFa}`,
    String(2020 + index),
    country.labelFa,
  ]);
  const provider = {
    async readSheet(sheetName) {
      if (sheetName === 'سینمایی') {
        return {
          headers: ['کد سیستم', 'اسم فیلم', 'سال', 'سازنده'],
          rows: rows.map((row) => [...row]),
        };
      }
      return {
        headers: ['کد سریال', 'اسم فیلم', 'سازنده', 'کد قسمت', 'Telegram File ID'],
        rows: [],
      };
    },
  };
  const overrides = Object.fromEntries(PRODUCER_COUNTRIES.map((country) => [
    `movie:origin-${country.id}`,
    { approvalStatus: 'approved', publicationStatus: 'published', genreIds: ['drama'] },
  ]));
  const baseMetadata = createFixtureMetadataProvider(overrides);
  const metadataProvider = activeCountryIds
    ? {
      ...baseMetadata,
      async listTaxonomyTerms(type) {
        if (type === 'country') {
          return baseMetadata.listTaxonomyTerms('country')
            .then((terms) => terms.filter((term) => activeCountryIds.includes(term.id)));
        }
        return baseMetadata.listTaxonomyTerms(type);
      },
    }
    : baseMetadata;
  return { provider, categories, metadataProvider };
}

test('supports countryId and origin filters for all seven producer countries', async () => {
  await withApiServer(producerCountryApiOptions(), async (baseUrl) => {
    const iranian = await jsonResponse(`${baseUrl}/api/v1/catalog/items?origin=iranian`);
    assert.equal(iranian.response.status, 200);
    assert.deepEqual(iranian.body.data.map((item) => item.id), ['movie:origin-IR']);
    assert.deepEqual(iranian.body.meta.filtersApplied, { origin: 'iranian' });

    const foreign = await jsonResponse(`${baseUrl}/api/v1/catalog/items?kind=movie&origin=foreign&genreId=drama`);
    assert.equal(foreign.response.status, 200);
    assert.deepEqual(foreign.body.data.map((item) => item.id), [
      'movie:origin-US', 'movie:origin-KR', 'movie:origin-JP',
      'movie:origin-IN', 'movie:origin-EG', 'movie:origin-ES',
    ]);
    assert.deepEqual(foreign.body.meta.filtersApplied, {
      kind: 'movie', origin: 'foreign', genreId: 'drama',
    });

    const korean = await jsonResponse(`${baseUrl}/api/v1/catalog/items?countryId=KR`);
    assert.equal(korean.response.status, 200);
    assert.deepEqual(korean.body.data.map((item) => item.id), ['movie:origin-KR']);
    assert.deepEqual(korean.body.data[0].countries, [{ id: 'KR', labelFa: 'کره جنوبی' }]);

    const foreignCategory = await jsonResponse(`${baseUrl}/api/v1/catalog/items?category=foreign-movies`);
    assert.equal(foreignCategory.response.status, 200);
    assert.deepEqual(foreignCategory.body.data.map((item) => item.id), foreign.body.data.map((item) => item.id));
  });
});

test('origin filters reject ambiguous combinations and incomplete country taxonomies', async () => {
  await withApiServer(producerCountryApiOptions(), async (baseUrl) => {
    for (const query of [
      'origin=somewhere',
      'origin=foreign&countryId=US',
      'origin=iranian&category=iranian-movies',
    ]) {
      const result = await jsonResponse(`${baseUrl}/api/v1/catalog/items?${query}`);
      assert.equal(result.response.status, 400, query);
      assert.equal(result.body.error.code, 'INVALID_FILTER', query);
    }
  });

  await withApiServer(producerCountryApiOptions({ activeCountryIds: ['IR', 'US'] }), async (baseUrl) => {
    const result = await jsonResponse(`${baseUrl}/api/v1/catalog/items?origin=foreign`);
    assert.equal(result.response.status, 400);
    assert.equal(result.body.error.code, 'FILTER_NOT_READY');
  });
});


test('country taxonomy fallback exposes all seven approved producer countries without metadata storage', async () => {
  await withApiServer({ provider: createFixtureProvider(), categories }, async (baseUrl) => {
    const response = await jsonResponse(`${baseUrl}/api/v1/catalog/taxonomies`);
    assert.equal(response.response.status, 200);
    assert.deepEqual(response.body.data.country.map((term) => term.id), [
      'IR', 'US', 'KR', 'JP', 'IN', 'EG', 'ES',
    ]);
    assert.deepEqual(response.body.meta.availableTypes, ['country']);
  });
});

test('searches public titles with Persian normalization and combines with shared filters', async () => {
  await withApiServer(options(), async (baseUrl) => {
    const result = await jsonResponse(
      `${baseUrl}/api/v1/catalog/items?q=فيلم%20ايراني&kind=movie&countryId=IR`,
    );
    assert.equal(result.response.status, 200);
    assert.deepEqual(result.body.data.map((item) => item.id), ['movie:fixture-movie-ir']);
    assert.deepEqual(result.body.meta.filtersApplied, {
      q: 'فيلم ايراني',
      kind: 'movie',
      countryId: 'IR',
    });
  });
});

test('supports title search within a category and rejects empty or oversized queries', async () => {
  await withApiServer(options(), async (baseUrl) => {
    const category = await jsonResponse(
      `${baseUrl}/api/v1/catalog/items?category=iranian-movies&q=ساختگی`,
    );
    assert.equal(category.response.status, 200);
    assert.deepEqual(category.body.data.map((item) => item.id), ['movie:fixture-movie-ir']);

    for (const query of ['q=', `q=${'x'.repeat(101)}`]) {
      const invalid = await jsonResponse(`${baseUrl}/api/v1/catalog/items?${query}`);
      assert.equal(invalid.response.status, 400);
      assert.equal(invalid.body.error.code, 'INVALID_FILTER');
    }
  });
});
