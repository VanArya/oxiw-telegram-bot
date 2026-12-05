'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  applyLegacyCountryMigration,
  createLegacyCountryMigrationPlan,
  replaceCountryFilter,
} = require('../src/catalog-legacy-country-migration');

function fixture() {
  const taxonomy = new Map([
    ['KO', { value: { id: 'KO', labelFa: 'کره جنوبی', enabled: true, sortOrder: 30 }, version: 4 }],
  ]);
  const metadata = new Map([
    ['movie:legacy-1', {
      value: {
        contentId: 'movie:legacy-1', approvalStatus: 'approved', publicationStatus: 'draft',
        countryIds: ['KO', 'KR', 'IR'], genreIds: [],
      },
      version: 2,
    }],
    ['series:legacy-2', {
      value: {
        contentId: 'series:legacy-2', approvalStatus: 'pending', publicationStatus: 'draft',
        countryIds: ['KO'], genreIds: [],
      },
      version: 1,
    }],
  ]);
  const categories = new Map([
    ['foreign-movies', {
      value: {
        id: 'foreign-movies', slug: 'foreign-movies', localizedTitle: { fa: 'خارجی' },
        enabled: true, filters: { all: [
          { field: 'kind', op: 'eq', value: 'movie' },
          { any: [
            { field: 'countryIds', op: 'contains', value: 'KO' },
            { field: 'countryIds', op: 'contains', value: 'JP' },
          ] },
        ] },
      },
      version: 3,
    }],
  ]);

  const provider = {
    async listAllTaxonomyTerms() { return [...taxonomy.values()].map(({ value }) => structuredClone(value)); },
    async listContentMetadataWithVersion() {
      return [...metadata.values()].map(({ value, version }) => ({ value: structuredClone(value), version }));
    },
    async listCategories() { return [...categories.values()].map(({ value }) => structuredClone(value)); },
    async getTaxonomyTermWithVersion(_type, id) {
      const record = taxonomy.get(id);
      return record ? structuredClone(record) : null;
    },
    async getContentMetadataWithVersion(id) {
      const record = metadata.get(id);
      return record ? structuredClone(record) : null;
    },
    async getCategoryWithVersion(id) {
      const record = categories.get(id);
      return record ? structuredClone(record) : null;
    },
    async upsertTaxonomyTerm(_type, id, value, options) {
      const current = taxonomy.get(id);
      assert.equal(current?.version ?? 0, options.expectedVersion);
      taxonomy.set(id, { value: structuredClone(value), version: options.expectedVersion + 1 });
    },
    async upsertContentMetadata(id, value, options) {
      const current = metadata.get(id);
      assert.equal(current?.version, options.expectedVersion);
      metadata.set(id, { value: structuredClone(value), version: options.expectedVersion + 1 });
    },
    async upsertCategory(id, value, options) {
      const current = categories.get(id);
      assert.equal(current?.version, options.expectedVersion);
      categories.set(id, { value: structuredClone(value), version: options.expectedVersion + 1 });
    },
    async deleteTaxonomyTerm(_type, id, options) {
      const current = taxonomy.get(id);
      assert.equal(current?.version, options.expectedVersion);
      taxonomy.delete(id);
    },
  };
  return { provider, taxonomy, metadata, categories };
}

test('replaces only countryIds filter leaves and preserves nested structure', () => {
  const original = {
    all: [
      { field: 'kind', op: 'eq', value: 'movie' },
      { any: [
        { field: 'countryIds', op: 'contains', value: 'KO' },
        { field: 'countryIds', op: 'contains', value: 'JP' },
      ] },
    ],
  };
  const result = replaceCountryFilter(original);
  assert.equal(result.changed, true);
  assert.deepEqual(result.value.all[1].any[0].value, 'KR');
  assert.deepEqual(result.value.all[1].any[1].value, 'JP');
  assert.deepEqual(original.all[1].any[0].value, 'KO');
});

test('dry run counts all content and category references without mutating records', async () => {
  const { provider, metadata, taxonomy } = fixture();
  const before = structuredClone([...metadata.entries()]);
  const plan = await createLegacyCountryMigrationPlan(provider);
  assert.deepEqual(plan.counts, {
    contentUpdates: 2, categoryUpdates: 1, createCanonical: 1, deleteLegacy: 1, conflicts: 0,
  });
  assert.equal(plan.planHash.length, 64);
  assert.deepEqual([...metadata.entries()], before);
  assert.equal(taxonomy.has('KO'), true);
});

test('applies KO to KR migration with de-duplication, filter updates and legacy deletion', async () => {
  const { provider, taxonomy, metadata, categories } = fixture();
  const plan = await createLegacyCountryMigrationPlan(provider);
  const result = await applyLegacyCountryMigration({
    provider, actorId: 'owner-test', expectedPlanHash: plan.planHash,
  });
  assert.equal(result.blocked, false);
  assert.equal(result.createdCanonical, true);
  assert.equal(result.deletedLegacy, true);
  assert.equal(taxonomy.has('KO'), false);
  assert.equal(taxonomy.get('KR').value.labelFa, 'کره جنوبی');
  assert.deepEqual(metadata.get('movie:legacy-1').value.countryIds, ['KR', 'IR']);
  assert.deepEqual(metadata.get('series:legacy-2').value.countryIds, ['KR']);
  assert.equal(categories.get('foreign-movies').value.filters.all[1].any[0].value, 'KR');
});

test('rejects a stale plan before any writes', async () => {
  const { provider, metadata, taxonomy } = fixture();
  const plan = await createLegacyCountryMigrationPlan(provider);
  metadata.get('movie:legacy-1').version += 1;
  const beforeTaxonomy = structuredClone([...taxonomy.entries()]);
  const result = await applyLegacyCountryMigration({
    provider, actorId: 'owner-test', expectedPlanHash: plan.planHash,
  });
  assert.equal(result.blocked, true);
  assert.equal(result.reason, 'MIGRATION_PLAN_STALE');
  assert.deepEqual([...taxonomy.entries()], beforeTaxonomy);
});

test('blocks references when the legacy or canonical taxonomy term is unavailable', async () => {
  const legacyFixture = fixture();
  legacyFixture.taxonomy.get('KO').value.enabled = false;
  const disabledLegacy = await createLegacyCountryMigrationPlan(legacyFixture.provider);
  assert.equal(disabledLegacy.conflicts.some(({ reason }) => reason === 'LEGACY_TERM_DISABLED_WITH_REFERENCES'), true);

  const missingFixture = fixture();
  missingFixture.taxonomy.delete('KO');
  const missingLegacy = await createLegacyCountryMigrationPlan(missingFixture.provider);
  assert.equal(missingLegacy.conflicts.some(({ reason }) => reason === 'LEGACY_TERM_MISSING_WITH_REFERENCES'), true);
});
