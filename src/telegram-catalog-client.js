'use strict';

const DEFAULT_CATALOG_API_BASE_URL = 'https://oxiw-catalog-core.onrender.com';
const PAGE_SIZE = 100;
const MAX_PAGES = 100;

function toLegacyCatalogRecord(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item) ||
      !['movie', 'series'].includes(item.kind) ||
      typeof item.title !== 'string' || !item.title.trim() ||
      typeof item.id !== 'string') {
    throw new TypeError('Catalog API returned an invalid item.');
  }

  const prefix = item.kind + ':';
  const systemCode = typeof item.systemCode === 'string' && item.systemCode.trim()
    ? item.systemCode.trim()
    : item.id.startsWith(prefix) ? item.id.slice(prefix.length) : '';
  if (!systemCode) throw new TypeError('Catalog API item has no stable system code.');

  const country = Array.isArray(item.countries)
    ? item.countries.find((entry) => entry && typeof entry.labelFa === 'string')?.labelFa || ''
    : '';
  const genres = Array.isArray(item.genres)
    ? item.genres.map((entry) => entry?.labelFa).filter((value) => typeof value === 'string' && value.trim())
    : [];

  const record = {
    'اسم فیلم': item.title,
    'نوع': item.kind === 'movie' ? 'سینمایی' : 'سریال',
    'سازنده': country,
    'ژانر': genres.join('، '),
    'کد سیستم': systemCode,
    'بازیگران': typeof item.actors === 'string' ? item.actors : '',
    'خلاصه داستان': typeof item.summary === 'string' ? item.summary : '',
    'امتیاز': item.rating === undefined || item.rating === null ? '' : String(item.rating),
    'زبان': typeof item.language === 'string' ? item.language : '',
    'پیشنهادی': item.suggested === true ? 'پیشنهادی' : 'خیر',
    'لینک تریلر': typeof item.trailerUrl === 'string' ? item.trailerUrl : '',
    'پوستر فیلم': typeof item.posterUrl === 'string' ? item.posterUrl : '',
    'شناسه URL': typeof item.urlId === 'string' ? item.urlId : '',
  };

  if (item.kind === 'movie') {
    record['سال'] = item.releaseYear === undefined ? '' : String(item.releaseYear);
  } else {
    record['کد سریال'] = systemCode;
    const metadata = item.seriesMetadata && typeof item.seriesMetadata === 'object'
      ? item.seriesMetadata : {};
    record['سال شروع'] = metadata.startYear === undefined ? '' : String(metadata.startYear);
    record['سال پایان'] = metadata.isOngoing === true
      ? 'در حال پخش'
      : metadata.endYear === undefined ? '' : String(metadata.endYear);
    record['تعداد فصل و قسمت'] = typeof metadata.seasonsAndEpisodes === 'string'
      ? metadata.seasonsAndEpisodes : '';
  }

  // The Catalog API intentionally never returns Telegram File ID. The
  // download bot resolves files separately from the stable system code.
  return Object.freeze(record);
}

function createTelegramCatalogClient({
  baseUrl = process.env.CATALOG_API_BASE_URL || DEFAULT_CATALOG_API_BASE_URL,
  fetchImpl = globalThis.fetch,
  randomFn = Math.random,
} = {}) {
  if (typeof baseUrl !== 'string' || !/^https?:\/\//i.test(baseUrl)) {
    throw new TypeError('A valid Catalog API base URL is required.');
  }
  if (typeof fetchImpl !== 'function') {
    throw new TypeError('A fetch implementation is required.');
  }
  if (typeof randomFn !== 'function') {
    throw new TypeError('A random number generator is required.');
  }

  const normalizedBaseUrl = baseUrl.replace(/\/+$/, '');

  async function fetchPage({ kind, query, origin, page }) {
    const url = new URL(normalizedBaseUrl + '/api/v1/catalog/items');
    url.searchParams.set('page', String(page));
    url.searchParams.set('pageSize', String(PAGE_SIZE));
    if (kind) url.searchParams.set('kind', kind);
    if (query !== undefined) url.searchParams.set('q', query);
    if (origin) url.searchParams.set('origin', origin);

    const response = await fetchImpl(url.toString(), {
      method: 'GET',
      headers: { accept: 'application/json' },
    });
    let body;
    try {
      body = await response.json();
    } catch {
      throw Object.assign(new Error('Catalog API returned invalid JSON.'), {
        code: 'CATALOG_API_INVALID_RESPONSE',
      });
    }
    if (!response.ok) {
      throw Object.assign(new Error('Catalog API request failed.'), {
        code: 'CATALOG_API_REQUEST_FAILED',
        status: response.status,
      });
    }
    if (!body || !Array.isArray(body.data) || !body.meta ||
        !Number.isInteger(Number(body.meta.total)) || Number(body.meta.total) < 0) {
      throw Object.assign(new Error('Catalog API response schema is invalid.'), {
        code: 'CATALOG_API_INVALID_RESPONSE',
      });
    }
    return body;
  }

  async function listItems({ kind, query, origin } = {}) {
    if (kind !== undefined && !['movie', 'series'].includes(kind)) {
      throw new TypeError('Invalid catalog content kind.');
    }
    if (query !== undefined && (typeof query !== 'string' || !query.trim() || query.length > 100)) {
      throw new TypeError('Invalid catalog search query.');
    }
    if (origin !== undefined && !['iranian', 'foreign'].includes(origin)) {
      throw new TypeError('Invalid catalog origin filter.');
    }

    const first = await fetchPage({ kind, query, origin, page: 1 });
    const total = Number(first.meta.total);
    const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (pageCount > MAX_PAGES) {
      throw Object.assign(new Error('Catalog result set exceeds the supported page limit.'), {
        code: 'CATALOG_API_RESULT_LIMIT',
      });
    }

    const items = [...first.data];
    for (let page = 2; page <= pageCount; page += 1) {
      const result = await fetchPage({ kind, query, origin, page });
      items.push(...result.data);
    }
    return Object.freeze(items.map(toLegacyCatalogRecord));
  }

  async function checkAccess() {
    const url = new URL(normalizedBaseUrl + '/health/ready');
    let response;
    try {
      response = await fetchImpl(url.toString(), {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(10000),
      });
    } catch {
      throw Object.assign(new Error('Catalog API is unavailable.'), {
        code: 'CATALOG_API_UNAVAILABLE',
      });
    }

    if (!response.ok) {
      throw Object.assign(new Error('Catalog API is not ready.'), {
        code: 'CATALOG_API_NOT_READY',
        status: response.status,
      });
    }

    let body;
    try {
      body = await response.json();
    } catch {
      throw Object.assign(new Error('Catalog API returned invalid readiness data.'), {
        code: 'CATALOG_API_INVALID_RESPONSE',
      });
    }
    if (!body || body.status !== 'ready') {
      throw Object.assign(new Error('Catalog API is not ready.'), {
        code: 'CATALOG_API_NOT_READY',
      });
    }
    return true;
  }

  async function getRandomItem({ kind, origin } = {}) {
    if (!['movie', 'series'].includes(kind)) {
      throw new TypeError('A valid catalog content kind is required.');
    }
    if (origin !== undefined && !['iranian', 'foreign'].includes(origin)) {
      throw new TypeError('Invalid catalog origin filter.');
    }

    const first = await fetchPage({ kind, origin, page: 1 });
    const total = Number(first.meta.total);
    if (total === 0) return null;

    const available = Math.min(total, PAGE_SIZE * MAX_PAGES);
    const sample = Number(randomFn());
    if (!Number.isFinite(sample) || sample < 0 || sample >= 1) {
      throw new TypeError('Random number generator must return a value in [0, 1).');
    }

    const index = Math.min(available - 1, Math.floor(sample * available));
    const page = Math.floor(index / PAGE_SIZE) + 1;
    const pageResult = page === 1 ? first : await fetchPage({ kind, origin, page });
    const item = pageResult.data[index % PAGE_SIZE];
    return item ? toLegacyCatalogRecord(item) : null;
  }

  return Object.freeze({
    checkAccess,
    listItems,
    getRandomItem,
    listMovies(options = {}) {
      return listItems({ ...options, kind: 'movie' });
    },
    listSeries(options = {}) {
      return listItems({ ...options, kind: 'series' });
    },
    searchMovies(query, origin) {
      return listItems({ kind: 'movie', query, origin });
    },
    searchSeries(query, origin) {
      return listItems({ kind: 'series', query, origin });
    },
  });
}

module.exports = {
  createTelegramCatalogClient,
  toLegacyCatalogRecord,
  DEFAULT_CATALOG_API_BASE_URL,
};
