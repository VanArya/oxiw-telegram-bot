'use strict';

const crypto = require('node:crypto');

const LEGACY_COUNTRY_ID = 'KO';
const CANONICAL_COUNTRY_ID = 'KR';
const CANONICAL_LABEL = 'کره جنوبی';

function replaceCountryFilter(expression) {
  if (Array.isArray(expression)) {
    let changed = false;
    const value = expression.map((item) => {
      const result = replaceCountryFilter(item);
      changed ||= result.changed;
      return result.value;
    });
    return { value, changed };
  }
  if (!expression || typeof expression !== 'object') return { value: expression, changed: false };
  if (expression.field === 'countryIds' && expression.value === LEGACY_COUNTRY_ID) {
    return { value: { ...expression, value: CANONICAL_COUNTRY_ID }, changed: true };
  }
  let changed = false;
  const value = {};
  for (const [key, child] of Object.entries(expression)) {
    const result = replaceCountryFilter(child);
    value[key] = result.value;
    changed ||= result.changed;
  }
  return { value, changed };
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]));
  }
  return value;
}

function hashPlan(plan) {
  return crypto.createHash('sha256').update(JSON.stringify(stable(plan))).digest('hex');
}

async function createLegacyCountryMigrationPlan(provider) {
  if (!provider ||
      typeof provider.listAllTaxonomyTerms !== 'function' ||
      typeof provider.listContentMetadataWithVersion !== 'function' ||
      typeof provider.listCategories !== 'function' ||
      typeof provider.getTaxonomyTermWithVersion !== 'function' ||
      typeof provider.getCategoryWithVersion !== 'function') {
    throw new TypeError('A readable writable catalog metadata provider is required.');
  }

  const [terms, metadataRecords, categories] = await Promise.all([
    provider.listAllTaxonomyTerms('country'),
    provider.listContentMetadataWithVersion(),
    provider.listCategories(),
  ]);
  const legacy = terms.find((term) => term.id === LEGACY_COUNTRY_ID) || null;
  const canonical = terms.find((term) => term.id === CANONICAL_COUNTRY_ID) || null;
  const [legacyVersioned, canonicalVersioned] = await Promise.all([
    legacy ? provider.getTaxonomyTermWithVersion('country', LEGACY_COUNTRY_ID) : null,
    canonical ? provider.getTaxonomyTermWithVersion('country', CANONICAL_COUNTRY_ID) : null,
  ]);
  const conflicts = [];

  if (legacy && legacy.labelFa !== CANONICAL_LABEL) {
    conflicts.push({ reason: 'LEGACY_LABEL_MISMATCH' });
  }
  if (canonical && canonical.labelFa !== CANONICAL_LABEL) {
    conflicts.push({ reason: 'CANONICAL_LABEL_MISMATCH' });
  }
  if (legacy && canonical && legacy.labelFa !== canonical.labelFa) {
    conflicts.push({ reason: 'COUNTRY_LABEL_COLLISION' });
  }

  const contentUpdates = [];
  for (const record of metadataRecords) {
    const value = record?.value;
    if (!value || !Array.isArray(value.countryIds) || !value.countryIds.includes(LEGACY_COUNTRY_ID)) continue;
    const countryIds = [...new Set(value.countryIds.map((id) => (
      id === LEGACY_COUNTRY_ID ? CANONICAL_COUNTRY_ID : id
    )))];
    contentUpdates.push({
      contentId: value.contentId,
      version: record.version,
      value: { ...value, countryIds },
    });
  }

  const categoryUpdates = [];
  for (const category of categories) {
    if (!category || category.filters === undefined) continue;
    const replaced = replaceCountryFilter(category.filters);
    if (replaced.changed) {
      const current = await provider.getCategoryWithVersion(category.id);
      if (!current) throw new Error('Category changed while preparing migration plan.');
      categoryUpdates.push({
        id: category.id,
        version: current.version,
        previous: current.value,
        value: { ...category, filters: replaced.value },
      });
    }
  }

  const hasLegacyReferences = contentUpdates.length > 0 || categoryUpdates.length > 0;
  if (!legacy && hasLegacyReferences) {
    conflicts.push({ reason: 'LEGACY_TERM_MISSING_WITH_REFERENCES' });
  }
  if (legacy && !legacy.enabled && hasLegacyReferences) {
    conflicts.push({ reason: 'LEGACY_TERM_DISABLED_WITH_REFERENCES' });
  }
  if (canonical && !canonical.enabled && hasLegacyReferences) {
    conflicts.push({ reason: 'CANONICAL_TERM_DISABLED_WITH_REFERENCES' });
  }

  const plan = {
    legacyExists: Boolean(legacy),
    canonicalExists: Boolean(canonical),
    legacyVersion: legacyVersioned?.version ?? null,
    canonicalVersion: canonicalVersioned?.version ?? null,
    createCanonical: Boolean(legacy && !canonical),
    contentUpdates,
    categoryUpdates,
    deleteLegacy: Boolean(legacy),
    conflicts,
  };
  return Object.freeze({
    ...plan,
    planHash: hashPlan(plan),
    counts: Object.freeze({
      contentUpdates: contentUpdates.length,
      categoryUpdates: categoryUpdates.length,
      createCanonical: plan.createCanonical ? 1 : 0,
      deleteLegacy: plan.deleteLegacy ? 1 : 0,
      conflicts: conflicts.length,
    }),
  });
}

async function applyLegacyCountryMigration({ provider, actorId, expectedPlanHash } = {}) {
  const plan = await createLegacyCountryMigrationPlan(provider);
  if (plan.conflicts.length) return { blocked: true, reason: 'MIGRATION_CONFLICT', plan };
  if (plan.planHash !== expectedPlanHash) return { blocked: true, reason: 'MIGRATION_PLAN_STALE', plan };

  if (plan.createCanonical) {
    const legacy = await provider.getTaxonomyTermWithVersion('country', LEGACY_COUNTRY_ID);
    if (!legacy || legacy.version !== plan.legacyVersion || legacy.value.labelFa !== CANONICAL_LABEL) {
      return { blocked: true, reason: 'MIGRATION_PLAN_STALE', plan };
    }
    await provider.upsertTaxonomyTerm('country', CANONICAL_COUNTRY_ID, {
      id: CANONICAL_COUNTRY_ID,
      labelFa: CANONICAL_LABEL,
      enabled: legacy.value.enabled,
      ...(legacy.value.sortOrder === undefined ? {} : { sortOrder: legacy.value.sortOrder }),
    }, { expectedVersion: 0, actorId });
  } else if (plan.canonicalExists) {
    const canonical = await provider.getTaxonomyTermWithVersion('country', CANONICAL_COUNTRY_ID);
    if (!canonical || canonical.version !== plan.canonicalVersion || canonical.value.labelFa !== CANONICAL_LABEL || !canonical.value.enabled) {
      return { blocked: true, reason: 'MIGRATION_CANONICAL_UNAVAILABLE', plan };
    }
  }

  const updatedContent = [];
  for (const update of plan.contentUpdates) {
    const current = await provider.getContentMetadataWithVersion(update.contentId);
    if (!current || current.version !== update.version) {
      return { blocked: true, reason: 'MIGRATION_PLAN_STALE', plan, updatedContent, updatedCategories: [] };
    }
    await provider.upsertContentMetadata(update.contentId, update.value, {
      expectedVersion: current.version, actorId,
    });
    updatedContent.push(update.contentId);
  }

  const updatedCategories = [];
  for (const update of plan.categoryUpdates) {
    const current = await provider.getCategoryWithVersion(update.id);
    if (!current || current.version !== update.version ||
        JSON.stringify(stable(current.value)) !== JSON.stringify(stable(update.previous))) {
      return { blocked: true, reason: 'MIGRATION_PLAN_STALE', plan, updatedContent, updatedCategories };
    }
    await provider.upsertCategory(update.id, update.value, {
      expectedVersion: current.version, actorId,
    });
    updatedCategories.push(update.id);
  }

  if (plan.deleteLegacy) {
    const finalPlan = await createLegacyCountryMigrationPlan(provider);
    if (finalPlan.conflicts.length || finalPlan.contentUpdates.length || finalPlan.categoryUpdates.length) {
      return { blocked: true, reason: 'MIGRATION_REFERENCES_REMAIN', plan, updatedContent, updatedCategories };
    }
    const legacy = await provider.getTaxonomyTermWithVersion('country', LEGACY_COUNTRY_ID);
    if (!legacy || legacy.version !== plan.legacyVersion) return { blocked: true, reason: 'MIGRATION_PLAN_STALE', plan, updatedContent, updatedCategories };
    await provider.deleteTaxonomyTerm('country', LEGACY_COUNTRY_ID, {
      expectedVersion: legacy.version, actorId,
    });
  }

  return {
    blocked: false,
    updatedContent,
    updatedCategories,
    createdCanonical: plan.createCanonical,
    deletedLegacy: plan.deleteLegacy,
  };
}

module.exports = {
  CANONICAL_COUNTRY_ID,
  CANONICAL_LABEL,
  LEGACY_COUNTRY_ID,
  applyLegacyCountryMigration,
  createLegacyCountryMigrationPlan,
  replaceCountryFilter,
};
