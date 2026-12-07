'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createTelegramCatalogClient, toLegacyCatalogRecord } = require('../src/telegram-catalog-client');

test('checks the Catalog Core readiness endpoint with a bounded timeout', async () => {
  const calls = [];
  const client = createTelegramCatalogClient({
    baseUrl: 'https://catalog.example/',
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return { ok: true, status: 200, async json() { return { status: 'ready' }; } };
    },
  });

  assert.equal(await client.checkAccess(), true);
  assert.equal(calls[0].url, 'https://catalog.example/health/ready');
  assert.equal(calls[0].options.method, 'GET');
  assert.equal(calls[0].options.signal instanceof AbortSignal, true);
});

test('fails closed when Catalog Core readiness is unavailable', async () => {
  const client = createTelegramCatalogClient({
    baseUrl: 'https://catalog.example',
    fetchImpl: async () => ({
      ok: false,
      status: 503,
      async json() { return { status: 'not_ready' }; },
    }),
  });

  await assert.rejects(client.checkAccess(), (error) =>
    error.code === 'CATALOG_API_NOT_READY' && error.status === 503
  );
});

test('maps public movie DTOs to the bot compatibility shape without file IDs', () => {
  const record = toLegacyCatalogRecord({
    id: 'movie:M-100',
    kind: 'movie',
    systemCode: 'M-100',
    title: 'فیلم ایرانی',
    releaseYear: 2025,
    countries: [{ id: 'IR', labelFa: 'ایران' }],
    genres: [{ id: 'drama', labelFa: 'درام' }],
    actors: 'بازیگر نمونه',
    summary: 'خلاصه',
    rating: 8.2,
    language: 'فارسی',
    suggested: true,
    trailerUrl: 'https://example.invalid/trailer',
    posterUrl: 'https://example.invalid/poster',
    urlId: 'iranian-movie',
  });
  assert.equal(record['کد سیستم'], 'M-100');
  assert.equal(record['سازنده'], 'ایران');
  assert.equal(record['سال'], '2025');
  assert.equal(record['ژانر'], 'درام');
  assert.equal(record['پیشنهادی'], 'پیشنهادی');
  assert.equal(record['امتیاز'], '8.2');
  assert.equal('Telegram File ID' in record, false);
});

test('maps series identity and metadata for existing bot renderers', () => {
  const record = toLegacyCatalogRecord({
    id: 'series:70711',
    kind: 'series',
    title: 'سریال کره‌ای',
    systemCode: '70711',
    countries: [{ id: 'KR', labelFa: 'کره جنوبی' }],
    seriesMetadata: {
      startYear: 2021,
      isOngoing: true,
      seasonsAndEpisodes: '۲ فصل',
    },
  });
  assert.equal(record['کد سریال'], '70711');
  assert.equal(record['کد سیستم'], '70711');
  assert.equal(record['سال شروع'], '2021');
  assert.equal(record['سال پایان'], 'در حال پخش');
  assert.equal(record['سازنده'], 'کره جنوبی');
});

test('paginates through the full catalog and passes kind, query, and origin filters', async () => {
  const calls = [];
  const client = createTelegramCatalogClient({
    baseUrl: 'https://catalog.example.invalid/',
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      calls.push(parsed);
      const page = Number(parsed.searchParams.get('page'));
      const total = 101;
      return {
        ok: true,
        async json() {
          return {
            data: [{
              id: `movie:M-${page}`,
              kind: 'movie',
              systemCode: `M-${page}`,
              title: `فیلم ${page}`,
              countries: [{ id: 'IR', labelFa: 'ایران' }],
            }],
            meta: { total, page, pageSize: 100 },
          };
        },
      };
    },
  });

  const results = await client.searchMovies('فیلم', 'iranian');
  assert.equal(results.length, 2);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].searchParams.get('kind'), 'movie');
  assert.equal(calls[0].searchParams.get('q'), 'فیلم');
  assert.equal(calls[0].searchParams.get('origin'), 'iranian');
  assert.equal(calls[1].searchParams.get('page'), '2');
});

test('fails closed on invalid responses, server errors, and invalid filters', async () => {
  const invalid = createTelegramCatalogClient({
    baseUrl: 'https://catalog.example.invalid',
    fetchImpl: async () => ({ ok: true, async json() { return { data: [] }; } }),
  });
  await assert.rejects(invalid.listMovies(), (error) =>
    error.code === 'CATALOG_API_INVALID_RESPONSE');

  const unavailable = createTelegramCatalogClient({
    baseUrl: 'https://catalog.example.invalid',
    fetchImpl: async () => ({ ok: false, status: 503, async json() { return {}; } }),
  });
  await assert.rejects(unavailable.listSeries(), (error) =>
    error.code === 'CATALOG_API_REQUEST_FAILED' && error.status === 503);

  await assert.rejects(invalid.searchMovies('', 'iranian'), /Invalid catalog search query/);
  await assert.rejects(invalid.listMovies({ origin: 'unknown' }), /Invalid catalog origin filter/);
});

test('selects a random item from a uniformly sampled catalog page', async () => {
  const calls = [];
  const client = createTelegramCatalogClient({
    baseUrl: 'https://catalog.example.invalid',
    randomFn: () => 0.5,
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      calls.push(parsed);
      const page = Number(parsed.searchParams.get('page'));
      const total = 250;
      const start = (page - 1) * 100;
      const count = Math.min(100, total - start);
      return {
        ok: true,
        async json() {
          return {
            data: Array.from({ length: count }, (_, index) => ({
              id: `movie:M-${start + index}`,
              kind: 'movie',
              systemCode: `M-${start + index}`,
              title: `فیلم ${start + index}`,
              countries: [{ id: 'US', labelFa: 'آمریکا' }],
            })),
            meta: { total, page, pageSize: 100 },
          };
        },
      };
    },
  });

  const result = await client.getRandomItem({ kind: 'movie', origin: 'foreign' });
  assert.equal(result['کد سیستم'], 'M-125');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].searchParams.get('kind'), 'movie');
  assert.equal(calls[0].searchParams.get('origin'), 'foreign');
  assert.equal(calls[1].searchParams.get('page'), '2');
});

test('returns null when the requested random catalog has no published items', async () => {
  const client = createTelegramCatalogClient({
    baseUrl: 'https://catalog.example.invalid',
    fetchImpl: async () => ({
      ok: true,
      async json() { return { data: [], meta: { total: 0, page: 1, pageSize: 100 } }; },
    }),
  });
  assert.equal(await client.getRandomItem({ kind: 'series' }), null);
});

test('rejects invalid random options and random number generators', async () => {
  assert.throws(() => createTelegramCatalogClient({
    baseUrl: 'https://catalog.example.invalid',
    randomFn: 1,
    fetchImpl: async () => ({}),
  }), /random number generator/i);

  const client = createTelegramCatalogClient({
    baseUrl: 'https://catalog.example.invalid',
    randomFn: () => 1,
    fetchImpl: async () => ({
      ok: true,
      async json() { return { data: [], meta: { total: 1, page: 1, pageSize: 100 } }; },
    }),
  });
  await assert.rejects(client.getRandomItem({ kind: 'movie' }), /value in \[0, 1\)/);
  await assert.rejects(client.getRandomItem({ kind: 'unknown' }), /content kind/i);
});
