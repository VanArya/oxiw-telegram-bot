'use strict';

const {
  filterCatalogItems,
  getCategoryItems,
} = require('./catalog-core');
const {
  mapCatalogSheetRow,
  toPublicCatalogDto,
} = require('./catalog-sheet-mapper');
const { assertCatalogMetadataProvider } = require('./catalog-metadata-provider');
const {
  CatalogDependencyError,
  classifyCatalogDependencyError,
  createCatalogDataValidationError,
} = require('./catalog-operational-errors');
const { MAX_DIRECT_CATEGORIES } = require('./catalog-metadata-validation');
const { isSeriesEpisodeRecord } = require('./series-episode-record');
const { PRODUCER_COUNTRIES } = require('./catalog-producer-country');

const SHEETS = Object.freeze(['سینمایی', 'سریال']);
const REQUIRED_HEADERS = Object.freeze({ movie: ['کد سیستم', 'اسم فیلم'], series: ['کد سریال', 'اسم فیلم'] });
const APPROVAL_STATUSES = new Set(['pending', 'approved', 'rejected', 'unknown']);
const PUBLICATION_STATUSES = new Set(['draft', 'published', 'archived', 'unknown']);
const TAXONOMY_TYPES = Object.freeze(['country', 'genre']);
// Public catalog is a read-heavy snapshot. Keep it warm for a full day to
// avoid repeatedly re-reading every Firestore metadata document on free-tier
// daily quotas. Admin mutations still explicitly invalidate this cache.
const DEFAULT_PUBLIC_SNAPSHOT_TTL_MS = 24 * 60 * 60 * 1000;

function createAsyncSnapshotCache({ ttlMs, clock }) {
  let generation = 0;
  let hasValue = false;
  let value;
  let expiresAt = 0;
  let pending;

  return Object.freeze({
    async get(loader) {
      const now = clock();
      if (hasValue && now < expiresAt) return value;
      if (pending && pending.generation === generation) return pending.promise;

      const currentGeneration = generation;
      const promise = Promise.resolve().then(loader);
      pending = { generation: currentGeneration, promise };
      try {
        const loaded = await promise;
        if (generation === currentGeneration) {
          value = loaded;
          hasValue = true;
          expiresAt = clock() + ttlMs;
        }
        return loaded;
      } finally {
        if (pending?.promise === promise) pending = undefined;
      }
    },
    clear() {
      generation += 1;
      hasValue = false;
      value = undefined;
      expiresAt = 0;
      pending = undefined;
    },
  });
}

function validateSnapshot(sheetName, snapshot) {
  if (
    !snapshot ||
    !Array.isArray(snapshot.headers) ||
    !Array.isArray(snapshot.rows)
  ) {
    throw new TypeError(`Invalid sheet snapshot: ${sheetName}`);
  }

  if (
    snapshot.headers.some((header) => typeof header !== 'string' || header.trim() === '') ||
    new Set(snapshot.headers).size !== snapshot.headers.length
  ) {
    throw new TypeError(`Invalid or duplicate headers: ${sheetName}`);
  }

  const codeHeaders = sheetName === 'سریال' ? ['کد سریال', 'کد سیستم'] : ['کد سیستم'];
  const requiredHeaders = ['اسم فیلم'];
  const missing = requiredHeaders.filter((header) => !snapshot.headers.includes(header));
  if (!codeHeaders.some((header) => snapshot.headers.includes(header))) missing.push(codeHeaders.join(' یا '));
  if (missing.length > 0) {
    throw new TypeError(`Missing required headers in ${sheetName}: ${missing.join(', ')}`);
  }

  if (snapshot.rows.some((row) => !Array.isArray(row) || row.length > snapshot.headers.length)) {
    throw new TypeError(`Invalid row structure: ${sheetName}`);
  }
}

function rowToRecord(headers, row) {
  return Object.fromEntries(headers.map((header, index) => [header, row[index]]));
}

function validTaxonomyTerms(terms, type) {
  if (!Array.isArray(terms)) throw new TypeError('Invalid catalog taxonomy response.');
  const ids = new Set();
  for (const term of terms) {
    if (
      !term || typeof term !== 'object' || Array.isArray(term) ||
      !Object.hasOwn(term, 'id') || !Object.hasOwn(term, 'labelFa') || !Object.hasOwn(term, 'enabled') ||
      typeof term.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(term.id) ||
      typeof term.labelFa !== 'string' || term.labelFa.trim() === '' ||
      term.enabled !== true || ids.has(term.id)
    ) {
      throw new TypeError('Invalid catalog taxonomy response.');
    }
    if (type === 'country' && !/^[A-Z]{2}$/.test(term.id)) {
      throw new TypeError('Invalid catalog taxonomy response.');
    }
    ids.add(term.id);
  }
  return ids;
}

function validMetadata(value, countryIds, genreIds) {
  if (
    !value || typeof value !== 'object' || Array.isArray(value) ||
    Object.hasOwn(value, 'visibility') ||
    !Object.hasOwn(value, 'approvalStatus') ||
    !Object.hasOwn(value, 'publicationStatus') ||
    !APPROVAL_STATUSES.has(value.approvalStatus) ||
    !PUBLICATION_STATUSES.has(value.publicationStatus)
  ) return false;

  for (const [field, allowed] of [['countryIds', countryIds], ['genreIds', genreIds]]) {
    if (!Object.hasOwn(value, field)) continue;
    if (value[field] === undefined) continue;
    if (
      !Array.isArray(value[field]) ||
      value[field].some((id) => typeof id !== 'string' || !allowed.has(id)) ||
      new Set(value[field]).size !== value[field].length
    ) return false;
  }
  if (Object.hasOwn(value, 'categoryIds') && value.categoryIds !== undefined &&
      (!Array.isArray(value.categoryIds) || value.categoryIds.length > MAX_DIRECT_CATEGORIES ||
       value.categoryIds.some((id) => typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) ||
       new Set(value.categoryIds).size !== value.categoryIds.length)) return false;
  return true;
}

function createCatalogSheetAdapter(provider, {
  metadataProvider,
  cacheTtlMs = 0,
  clock = () => Date.now(),
} = {}) {
  if (!provider || typeof provider.readSheet !== 'function') {
    throw new TypeError('Provider must implement readSheet(sheetName).');
  }
  if (metadataProvider !== undefined) assertCatalogMetadataProvider(metadataProvider);
  if (!Number.isSafeInteger(cacheTtlMs) || cacheTtlMs < 0 || typeof clock !== 'function') {
    throw new TypeError('Invalid public catalog snapshot cache configuration.');
  }

  const contentsCache = createAsyncSnapshotCache({ ttlMs: cacheTtlMs, clock });
  const categoriesCache = createAsyncSnapshotCache({ ttlMs: cacheTtlMs, clock });
  const taxonomyCaches = new Map(TAXONOMY_TYPES.map((type) => [
    type,
    createAsyncSnapshotCache({ ttlMs: cacheTtlMs, clock }),
  ]));

  async function loadCategoriesUncached() {
    if (!metadataProvider) return [];
    try {
      const categories = await metadataProvider.listCategories();
      if (!Array.isArray(categories)) throw new TypeError();
      return categories;
    } catch (error) {
      if (error instanceof CatalogDependencyError) throw error;
      if (error instanceof TypeError) {
        throw createCatalogDataValidationError(
          'firestore', 'category_validation', 'Catalog metadata is unavailable.',
        );
      }
      throw classifyCatalogDependencyError(
        'firestore', 'category_read', error, 'Catalog metadata is unavailable.',
      );
    }
  }

  async function listCategories(fallbackCategories = []) {
    if (!metadataProvider) return fallbackCategories;
    return categoriesCache.get(loadCategoriesUncached);
  }

  async function loadTaxonomyTermsUncached(type) {
    if (!metadataProvider) {
      if (type === 'country') {
        return PRODUCER_COUNTRIES.map(({ id, labelFa }, index) => ({
          id, labelFa, enabled: true, sortOrder: (index + 1) * 10,
        }));
      }
      return [];
    }
    let terms;
    try {
      terms = await metadataProvider.listTaxonomyTerms(type);
    } catch (error) {
      if (error instanceof CatalogDependencyError) throw error;
      throw classifyCatalogDependencyError(
        'firestore', 'taxonomy_read', error, 'Catalog metadata is unavailable.',
      );
    }
    try {
      validTaxonomyTerms(terms, type);
      if (type === 'country') {
        const byId = new Map(terms.map((term) => [term.id, term]));
        return PRODUCER_COUNTRIES
          .map(({ id }) => byId.get(id))
          .filter(Boolean);
      }
      return terms;
    } catch {
      throw createCatalogDataValidationError(
        'firestore', 'taxonomy_validation', 'Catalog metadata is unavailable.',
      );
    }
  }

  async function listTaxonomyTerms(type) {
    if (!TAXONOMY_TYPES.includes(type)) return [];
    if (!metadataProvider) return loadTaxonomyTermsUncached(type);
    return taxonomyCaches.get(type).get(() => loadTaxonomyTermsUncached(type));
  }

  async function loadContentsUncached() {
    const snapshots = await Promise.all(SHEETS.map((sheetName) => provider.readSheet(sheetName)));
    const contents = [];
    const sourceRecordsById = new Map();
    const sourceHasProducerCountryHeaderById = new Map();

    const seenIds = new Set();
    snapshots.forEach((snapshot, sheetIndex) => {
      const sheetName = SHEETS[sheetIndex];
      try {
        validateSnapshot(sheetName, snapshot);
      } catch (error) {
        throw createCatalogDataValidationError(
          'sheets', 'sheet_snapshot_validation', error.message,
        );
      }

      snapshot.rows.forEach((row, rowIndex) => {
        const record = rowToRecord(snapshot.headers, row);
        // Episode rows belong to their parent series and are excluded from public catalog listings.
        if (sheetName === 'سریال' && isSeriesEpisodeRecord(record)) return;
        let mapped;
        try {
          mapped = mapCatalogSheetRow(sheetName, record);
        } catch (error) {
          // Invalid individual rows are excluded from public reads so one
          // incomplete Sheet entry cannot take the whole catalog offline.
          // Protected admin diagnostics and reconciliation still report the
          // exact source row and validation issue for repair.
          if (error instanceof TypeError) return;
          throw error;
        }
        if (seenIds.has(mapped.content.id)) {
          throw createCatalogDataValidationError(
            'sheets', 'sheet_identity_validation',
            `Duplicate catalog identity in ${sheetName} at index ${rowIndex}.`,
          );
        }
        seenIds.add(mapped.content.id);
        // The live `سازنده` column is authoritative when present. Metadata country
        // remains a compatibility fallback only for older sheets without that header.
        sourceRecordsById.set(mapped.content.id, mapped.sourceRecord);
        sourceHasProducerCountryHeaderById.set(
          mapped.content.id,
          snapshot.headers.includes('سازنده'),
        );
        delete mapped.content.genreIds;
        mapped.content.approvalStatus = 'unknown';
        mapped.content.publicationStatus = 'unknown';
        contents.push(mapped.content);
      });
    });

    if (!metadataProvider) {
      return { contents, countryLabels: undefined, sourceRecordsById };
    }

    let countryIds;
    let genreIds;
    let countryLabels;
    let genreLabels;
    let countryTerms;
    let genreTerms;
    try {
      [countryTerms, genreTerms] = await Promise.all([
        listTaxonomyTerms('country'),
        listTaxonomyTerms('genre'),
      ]);
    } catch (error) {
      if (error instanceof CatalogDependencyError) throw error;
      throw classifyCatalogDependencyError(
        'firestore', 'taxonomy_read', error, 'Catalog metadata is unavailable.',
      );
    }
    try {
      countryIds = validTaxonomyTerms(countryTerms, 'country');
      genreIds = validTaxonomyTerms(genreTerms, 'genre');
      countryLabels = Object.fromEntries(countryTerms.map(({ id, labelFa }) => [id, labelFa]));
      genreLabels = Object.fromEntries(genreTerms.map(({ id, labelFa }) => [id, labelFa]));
    } catch {
      throw createCatalogDataValidationError(
        'firestore', 'taxonomy_validation', 'Catalog metadata is unavailable.',
      );
    }

    let metadataById;
    try {
      if (typeof metadataProvider.getContentMetadataBatch === 'function') {
        metadataById = await metadataProvider.getContentMetadataBatch(contents.map(({ id }) => id));
      } else {
        const entries = await Promise.all(contents.map(async (content) => [
          content.id,
          await metadataProvider.getContentMetadata(content.id),
        ]));
        metadataById = new Map(entries);
      }
      if (!(metadataById instanceof Map)) throw new TypeError();
    } catch (error) {
      if (error instanceof CatalogDependencyError) throw error;
      throw classifyCatalogDependencyError(
        'firestore', 'metadata_read', error, 'Catalog metadata is unavailable.',
      );
    }

    const resolvedContents = await Promise.all(contents.map(async (content) => {
      try {
        const metadata = metadataById.get(content.id);

        // For current schemas, legacy metadata country values are irrelevant.
        // Do not let a stale country taxonomy entry invalidate approval/publication.
        const hasProducerCountryHeader = sourceHasProducerCountryHeaderById.get(content.id);
        const metadataForValidation = metadata && hasProducerCountryHeader
          ? { ...metadata, countryIds: undefined }
          : metadata;

        // Genre and publication workflow remain metadata-owned. Producer country
        // comes from the current sheet schema; old schemas may still fall back to metadata.
        delete content.genreIds;
        if (!validMetadata(metadataForValidation, countryIds, genreIds)) {
          content.approvalStatus = 'unknown';
          content.publicationStatus = 'unknown';
          return content;
        }

        if (metadata.countryIds !== undefined && !sourceHasProducerCountryHeaderById.get(content.id)) {
          content.countryIds = [...metadata.countryIds];
        }
        if (metadata.genreIds !== undefined) content.genreIds = [...metadata.genreIds];
        content.categoryIds = metadata.categoryIds ? [...metadata.categoryIds] : [];
        content.approvalStatus = metadata.approvalStatus;
        content.publicationStatus = metadata.publicationStatus;
        return content;
      } catch (error) {
        if (error instanceof CatalogDependencyError) throw error;
        throw classifyCatalogDependencyError(
          'firestore', 'metadata_read', error, 'Catalog metadata is unavailable.',
        );
      }
    }));
    return { contents: resolvedContents, countryLabels, genreLabels, sourceRecordsById };
  }

  async function loadContents() {
    if (!metadataProvider) return loadContentsUncached();
    return contentsCache.get(loadContentsUncached);
  }

  function clearCache() {
    contentsCache.clear();
    categoriesCache.clear();
    for (const cache of taxonomyCaches.values()) cache.clear();
  }

  return Object.freeze({
    clearCache,
    async listItems(filter) {
      const { contents, countryLabels, genreLabels, sourceRecordsById } = await loadContents();
      return filterCatalogItems(contents, filter)
        .map((content) => toPublicCatalogDto({
          content,
          sourceRecord: sourceRecordsById.get(content.id),
        }, countryLabels ? { countryLabels, genreLabels } : undefined))
        .filter(Boolean);
    },

    async listCategoryItems(category) {
      const { contents, countryLabels, genreLabels, sourceRecordsById } = await loadContents();
      return getCategoryItems(contents, category)
        .map((content) => toPublicCatalogDto({
          content,
          sourceRecord: sourceRecordsById.get(content.id),
        }, countryLabels ? { countryLabels, genreLabels } : undefined))
        .filter(Boolean);
    },

    listCategories,
    listTaxonomyTerms,
  });
}

module.exports = { createCatalogSheetAdapter, DEFAULT_PUBLIC_SNAPSHOT_TTL_MS };
