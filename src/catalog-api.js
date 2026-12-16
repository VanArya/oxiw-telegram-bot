'use strict';

const crypto = require('node:crypto');
const express = require('express');
const { getCategoryItems, listCategories, searchCatalogItems } = require('./catalog-core');
const { PRODUCER_COUNTRIES } = require('./catalog-producer-country');
const { createCatalogSheetAdapter } = require('./catalog-sheet-adapter');
const {
  CatalogDependencyError,
  createCatalogDependencyError,
} = require('./catalog-operational-errors');
const {
  createCatalogOperationalLogger,
  reportCatalogRequestFailure,
} = require('./catalog-operational-logger');

const BASE_PATH = '/api/v1/catalog';
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;
const ALLOWED_QUERY_KEYS = new Set([
  'kind', 'countryId', 'origin', 'genreId', 'category', 'q', 'year', 'sort', 'page', 'pageSize',
]);
const IGNORED_TRACKING_QUERY_KEYS = new Set([
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id',
  'gclid', 'dclid', 'fbclid', 'msclkid',
]);

class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function requestId() {
  return crypto.randomUUID();
}

function sendError(res, error, id = requestId()) {
  const known = error instanceof ApiError;
  const status = known ? error.status : 500;
  const code = known ? error.code : 'INTERNAL_ERROR';
  const message = known ? error.message : 'در پردازش درخواست خطایی رخ داد.';
  return res.status(status).json({
    error: { code, message, requestId: id },
  });
}

function readSingleQuery(query, key) {
  const values = query.getAll(key);
  if (values.length > 1) {
    throw new ApiError(400, 'INVALID_FILTER', `پارامتر ${key} نباید تکرار شود.`);
  }
  return values[0];
}

function positiveInteger(value, key, fallback, maximum) {
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(value)) {
    throw new ApiError(400, 'INVALID_PAGINATION', `پارامتر ${key} معتبر نیست.`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || (maximum && parsed > maximum)) {
    throw new ApiError(400, 'INVALID_PAGINATION', `پارامتر ${key} خارج از محدوده است.`);
  }
  return parsed;
}

function parseListQuery(searchParams, { countryTerms, genreTerms, categories, metadataEnabled }) {
  const unsupportedQueryKeys = [...new Set(searchParams.keys())]
    .filter((key) => !ALLOWED_QUERY_KEYS.has(key) && !IGNORED_TRACKING_QUERY_KEYS.has(key));
  if (unsupportedQueryKeys.length > 0) {
    const error = new ApiError(400, 'INVALID_FILTER', 'یکی از پارامترهای فیلتر پشتیبانی نمی‌شود.');
    error.unsupportedQueryKeys = unsupportedQueryKeys;
    throw error;
  }

  const values = Object.fromEntries(
    [...ALLOWED_QUERY_KEYS].map((key) => [key, readSingleQuery(searchParams, key)]),
  );

  if (values.origin !== undefined && !['iranian', 'foreign'].includes(values.origin)) {
    throw new ApiError(400, 'INVALID_FILTER', 'مبدأ تولید باید ایرانی یا خارجی باشد.');
  }
  if (values.origin !== undefined && values.countryId !== undefined) {
    throw new ApiError(400, 'INVALID_FILTER', 'فیلتر مبدأ تولید را با کشور مشخص ترکیب نکنید.');
  }
  if (values.genreId !== undefined && !metadataEnabled) {
    throw new ApiError(400, 'FILTER_NOT_READY', 'فیلتر ژانر هنوز در منبع فراداده فعال نیست.');
  }

  const filters = [];
  const filtersApplied = {};
  const query = values.q === undefined ? undefined : values.q.normalize('NFC').trim();
  if (query !== undefined) {
    if (!query || query.length > 100) {
      throw new ApiError(400, 'INVALID_FILTER', 'عبارت جست‌وجو باید بین ۱ تا ۱۰۰ نویسه باشد.');
    }
    filtersApplied.q = query;
  }
  if (values.category !== undefined) {
    if (!categories.some((category) => category.slug === values.category && category.enabled === true)) {
      throw new ApiError(400, 'INVALID_FILTER', 'دسته‌بندی پشتیبانی نمی‌شود.');
    }
    if (['kind', 'countryId', 'origin', 'genreId', 'year'].some((key) => values[key] !== undefined)) {
      throw new ApiError(400, 'INVALID_FILTER', 'دسته‌بندی را نمی‌توان با فیلترهای دیگر ترکیب کرد.');
    }
    filtersApplied.category = values.category;
  }
  if (values.kind !== undefined) {
    if (!['movie', 'series'].includes(values.kind)) {
      throw new ApiError(400, 'INVALID_FILTER', 'نوع محتوا پشتیبانی نمی‌شود.');
    }
    filters.push({ field: 'kind', op: 'eq', value: values.kind });
    filtersApplied.kind = values.kind;
  }
  if (values.countryId !== undefined) {
    if (!countryTerms.some((term) => term.id === values.countryId)) {
      throw new ApiError(400, 'INVALID_FILTER', 'شناسهٔ کشور در taxonomy پشتیبانی‌شده نیست.');
    }
    filters.push({ field: 'countryIds', op: 'contains', value: values.countryId });
    filtersApplied.countryId = values.countryId;
  }
  if (values.origin !== undefined) {
    const countryIds = values.origin === 'iranian'
      ? ['IR']
      : PRODUCER_COUNTRIES.filter((country) => country.id !== 'IR').map((country) => country.id);
    const activeCountryIds = new Set(countryTerms.map((term) => term.id));
    if (!countryIds.every((id) => activeCountryIds.has(id))) {
      throw new ApiError(400, 'FILTER_NOT_READY', 'Taxonomy کشورها هنوز کامل نشده است.');
    }
    filters.push(values.origin === 'iranian'
      ? { field: 'countryIds', op: 'contains', value: 'IR' }
      : { any: countryIds.map((id) => ({ field: 'countryIds', op: 'contains', value: id })) });
    filtersApplied.origin = values.origin;
  }
  if (values.genreId !== undefined) {
    if (!genreTerms.some((term) => term.id === values.genreId)) {
      throw new ApiError(400, 'INVALID_FILTER', 'شناسهٔ ژانر در taxonomy پشتیبانی‌شده نیست.');
    }
    filters.push({ field: 'genreIds', op: 'contains', value: values.genreId });
    filtersApplied.genreId = values.genreId;
  }
  if (values.sort !== undefined) {
    if (values.sort !== 'rating_desc') {
      throw new ApiError(400, 'INVALID_FILTER', 'مرتب‌سازی پشتیبانی نمی‌شود.');
    }
    filtersApplied.sort = values.sort;
  }
  if (values.year !== undefined) {
    if (values.kind === 'series') {
      throw new ApiError(400, 'INVALID_FILTER', 'فیلتر year فقط برای فیلم سینمایی پشتیبانی می‌شود.');
    }
    if (!/^\d{4}$/.test(values.year)) {
      throw new ApiError(400, 'INVALID_FILTER', 'سال باید یک عدد چهاررقمی باشد.');
    }
    const year = Number(values.year);
    if (year < 1800 || year > 3000) {
      throw new ApiError(400, 'INVALID_FILTER', 'سال باید بین 1800 و 3000 باشد.');
    }
    filters.push({ field: 'releaseYear', op: 'eq', value: year });
    filtersApplied.year = year;
  }

  return {
    filter: filters.length === 0 ? undefined : { all: filters },
    query,
    filtersApplied,
    sort: values.sort,
    page: positiveInteger(values.page, 'page', 1),
    pageSize: positiveInteger(values.pageSize, 'pageSize', DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE),
  };
}

function publicCategory(category) {
  getCategoryItems([], category);
  const localizedTitle = {};
  if (category.localizedTitle && typeof category.localizedTitle === 'object') {
    for (const [locale, title] of Object.entries(category.localizedTitle)) {
      if (/^[a-z]{2}(?:-[A-Z]{2})?$/.test(locale) && typeof title === 'string') {
        localizedTitle[locale] = title;
      }
    }
  }
  return {
    id: category.id,
    slug: category.slug,
    localizedTitle,
    sortOrder: Number.isFinite(category.sortOrder) ? category.sortOrder : 0,
    filters: publicFilter(category.filters),
  };
}

function publicFilter(filter) {
  if (filter === undefined || filter === null) return undefined;
  if (Object.hasOwn(filter, 'all')) {
    return { all: filter.all.map(publicFilter) };
  }
  if (Object.hasOwn(filter, 'any')) {
    return { any: filter.any.map(publicFilter) };
  }
  return { field: filter.field, op: filter.op, value: filter.value };
}

function createCatalogApi({
  provider,
  categories = [],
  metadataProvider,
  logger = createCatalogOperationalLogger(),
  cacheTtlMs = 0,
}) {
  const adapter = createCatalogSheetAdapter(provider, { metadataProvider, cacheTtlMs });
  const app = express();
  // Admin writes invalidate both the HTTP response cache and this source snapshot.
  app.clearCache = () => adapter.clearCache();
  app.disable('x-powered-by');

  app.get(`${BASE_PATH}/items`, async (req, res) => {
    const id = requestId();
    try {
      const [activeCategories, countryTerms, genreTerms] = await Promise.all([
        adapter.listCategories(categories),
        adapter.listTaxonomyTerms('country'),
        adapter.listTaxonomyTerms('genre'),
      ]);
      const parsed = parseListQuery(new URL(req.originalUrl, 'http://localhost').searchParams, {
        countryTerms,
        genreTerms,
        categories: listCategories(activeCategories),
        metadataEnabled: metadataProvider !== undefined,
      });
      const selectedCategory = parsed.filtersApplied.category === undefined
        ? undefined
        : listCategories(activeCategories).find((category) => category.slug === parsed.filtersApplied.category);
      const items = selectedCategory
        ? await adapter.listCategoryItems(selectedCategory)
        : await adapter.listItems(parsed.filter);
      let matchedItems = parsed.query === undefined ? items : searchCatalogItems(items, parsed.query);
      if (parsed.sort === 'rating_desc') {
        matchedItems = matchedItems.slice().sort((left, right) => {
          const leftRating = Number.isFinite(left.rating) ? left.rating : null;
          const rightRating = Number.isFinite(right.rating) ? right.rating : null;
          if (leftRating === null && rightRating !== null) return 1;
          if (rightRating === null && leftRating !== null) return -1;
          if (leftRating !== null && rightRating !== null && leftRating !== rightRating) {
            return rightRating - leftRating;
          }
          return String(left.id).localeCompare(String(right.id));
        });
      }
      const start = (parsed.page - 1) * parsed.pageSize;
      if (!Number.isSafeInteger(start)) {
        throw new ApiError(400, 'INVALID_PAGINATION', 'محدودهٔ صفحه‌بندی معتبر نیست.');
      }
      return res.json({
        data: matchedItems.slice(start, start + parsed.pageSize),
        meta: {
          page: parsed.page,
          pageSize: parsed.pageSize,
          total: matchedItems.length,
          filtersApplied: parsed.filtersApplied,
        },
      });
    } catch (error) {
      if (Array.isArray(error?.unsupportedQueryKeys)) {
        // Log parameter names only; never log query values or source content.
        console.warn('[catalog-api-diagnostic]', JSON.stringify({
          event: 'unsupported_query_parameters',
          requestId: id,
          keys: error.unsupportedQueryKeys.slice(0, 20),
        }));
      }
      if (!(error instanceof ApiError)) {
        const diagnostic = error instanceof CatalogDependencyError
          ? error
          : createCatalogDependencyError({
            dependency: 'catalog',
            stage: 'request_handler',
            errorCode: 'CATALOG_UNEXPECTED',
            message: 'Catalog request failed.',
          });
        reportCatalogRequestFailure(logger, {
          requestId: id,
          dependency: diagnostic.dependency,
          stage: diagnostic.stage,
          errorCode: diagnostic.errorCode,
          diagnosticContext: diagnostic.diagnosticContext,
          causeDiagnostic: diagnostic.causeDiagnostic,
        });
      }
      return sendError(res, error, id);
    }
  });

  app.get(`${BASE_PATH}/items/:id`, async (req, res) => {
    try {
      const items = await adapter.listItems();
      const item = items.find((candidate) => candidate.id === req.params.id);
      if (!item) throw new ApiError(404, 'NOT_FOUND', 'محتوا پیدا نشد.');
      return res.json({ data: item });
    } catch (error) {
      return sendError(res, error);
    }
  });

  app.get(`${BASE_PATH}/categories`, async (req, res) => {
    try {
      const active = listCategories(await adapter.listCategories(categories)).map(publicCategory);
      return res.json({ data: active });
    } catch (error) {
      return sendError(res, error);
    }
  });

  app.get(`${BASE_PATH}/taxonomies`, async (req, res) => {
    try {
      const [countryTerms, genreTerms] = await Promise.all([
        adapter.listTaxonomyTerms('country'),
        adapter.listTaxonomyTerms('genre'),
      ]);
      const data = {
        country: countryTerms.map(({ id, labelFa }) => ({ id, labelFa })),
      };
      if (metadataProvider !== undefined) {
        data.genre = genreTerms.map(({ id, labelFa }) => ({ id, labelFa }));
      }
      return res.json({
        data,
        meta: { availableTypes: Object.keys(data) },
      });
    } catch (error) {
      return sendError(res, error);
    }
  });

  app.use((req, res) => {
    return sendError(res, new ApiError(404, 'NOT_FOUND', 'مسیر درخواست پیدا نشد.'));
  });

  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    return sendError(res, error);
  });

  return app;
}

module.exports = { createCatalogApi };
