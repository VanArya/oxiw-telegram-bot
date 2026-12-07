'use strict';

const MOVIE_SHEET = 'سینمایی';
const SERIES_SHEET = 'سریال';
const YEAR_MIN = 1800;
const YEAR_MAX = 3000;
const { createCatalogContentId } = require('./catalog-content-identity');
const { isPubliclyVisible } = require('./catalog-core');
const { PRODUCER_COUNTRIES, getProducerCountry } = require('./catalog-producer-country');

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasNonEmptyIdentity(value) {
  return (typeof value === 'string' && value.trim() !== '') ||
    (typeof value === 'number' && Number.isFinite(value));
}

function requiredText(row, fieldName) {
  const value = row[fieldName];
  if (
    (typeof value !== 'string' && typeof value !== 'number') ||
    (typeof value === 'number' && !Number.isFinite(value)) ||
    String(value).trim() === ''
  ) {
    throw new TypeError(`Missing or invalid required field: ${fieldName}`);
  }
  return String(value).trim();
}

function optionalYear(row, fieldName) {
  const value = row[fieldName];
  if (value === undefined || value === null || value === '') {
    return undefined;
  }

  const year = typeof value === 'number'
    ? value
    : typeof value === 'string' && /^\d{4}$/.test(value.trim())
      ? Number(value.trim())
      : NaN;

  if (!Number.isInteger(year) || year < YEAR_MIN || year > YEAR_MAX) {
    throw new TypeError(`Invalid year field: ${fieldName}`);
  }
  return year;
}


function optionalSourceText(row, fieldName) {
  const value = row?.[fieldName];
  if (value === undefined || value === null) return undefined;
  const text = String(value).normalize('NFC').trim();
  return text === '' ? undefined : text;
}

function normalizeDigits(value) {
  return String(value).replace(/[۰-۹]/gu, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
    .replace(/[٠-٩]/gu, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/\u066b/gu, '.')
    .replace(/\u066c/gu, '');
}

function mapCatalogSheetRow(sheetName, row) {
  if (!isRecord(row)) {
    throw new TypeError('Row must be an object keyed by sheet headers.');
  }

  let kind;
  if (sheetName === MOVIE_SHEET) {
    kind = 'movie';
  } else if (sheetName === SERIES_SHEET) {
    kind = 'series';
  } else {
    throw new TypeError('Unsupported catalog sheet.');
  }

  // Older/mixed Sheets layouts can contain both columns while leaving
  // "کد سریال" blank on rows whose actual parent identity is in "کد سیستم".
  // Resolve by row value, not merely by header presence.
  const codeHeader = kind === 'series'
    ? (hasNonEmptyIdentity(row['کد سریال']) ? 'کد سریال' : 'کد سیستم')
    : 'کد سیستم';
  const content = {
    id: createCatalogContentId(kind, requiredText(row, codeHeader)),
    kind,
    title: requiredText(row, 'اسم فیلم'),
  };
  const suggestedValue = optionalSourceText(row, 'پیشنهادی');
  if (suggestedValue !== undefined) {
    content.suggested = ['پیشنهادی', 'بله', 'true', 'yes', '1']
      .includes(suggestedValue.toLocaleLowerCase('fa'));
  }
  if (kind === 'movie') {
    const releaseYear = optionalYear(row, 'سال');
    if (releaseYear !== undefined) {
      content.releaseYear = releaseYear;
    }
  } else {
    const startYear = optionalYear(row, 'سال شروع');
    const rawEndYear = row['سال پایان'];
    const isOngoing = typeof rawEndYear === 'string' &&
      rawEndYear.normalize('NFC').trim() === 'در حال پخش';
    const endYear = isOngoing ? undefined : optionalYear(row, 'سال پایان');
    if (startYear !== undefined && endYear !== undefined && startYear > endYear) {
      throw new TypeError('Series start year cannot be after end year.');
    }
    content.seriesMetadata = {};
    if (startYear !== undefined) content.seriesMetadata.startYear = startYear;
    if (endYear !== undefined) {
      content.seriesMetadata.endYear = endYear;
      content.seriesMetadata.isOngoing = false;
    }
    if (isOngoing) content.seriesMetadata.isOngoing = true;
    if (row['تعداد فصل و قسمت'] !== undefined) {
      content.seriesMetadata.seasonsAndEpisodes = row['تعداد فصل و قسمت'];
    }
  }

  const producerCountryValue = row['سازنده'];
  const producerCountry = getProducerCountry(producerCountryValue);
  const mappingWarnings = [];
  if (producerCountry) {
    content.producerCountry = producerCountry.labelFa;
    content.countryIds = [producerCountry.id];
  } else if (typeof producerCountryValue === 'string' && producerCountryValue.trim() !== '') {
    // Unknown values are preserved in the protected source row for admin repair,
    // but never used to classify content or silently mapped to another country.
    mappingWarnings.push({ field: 'سازنده', code: 'UNKNOWN_PRODUCER_COUNTRY' });
  }

  // Keep the source row for a controlled migration adapter. Never expose this
  // object through the public Catalog API or log it; it may contain file IDs.
  return {
    content,
    mappingWarnings,
    sourceRecord: { ...row },
    sourceSheet: sheetName,
  };
}

function toPublicCatalogDto(mappedRecord, { countryLabels = {}, genreLabels = {} } = {}) {
  const content = mappedRecord && mappedRecord.content;
  if (
    !isRecord(content) ||
    !isPubliclyVisible(content) ||
    typeof content.id !== 'string' ||
    !['movie', 'series'].includes(content.kind) ||
    typeof content.title !== 'string'
  ) {
    return null;
  }

  const dto = { id: content.id, kind: content.kind, title: content.title };
  const sourceRecord = isRecord(mappedRecord.sourceRecord) ? mappedRecord.sourceRecord : {};
  const codeHeader = content.kind === 'series'
    ? (optionalSourceText(sourceRecord, 'کد سریال') ? 'کد سریال' : 'کد سیستم')
    : 'کد سیستم';
  const systemCode = optionalSourceText(sourceRecord, codeHeader);
  if (systemCode) dto.systemCode = systemCode;

  const sourceFields = [
    ['actors', 'بازیگران'],
    ['summary', 'خلاصه داستان'],
    ['language', 'زبان'],
    ['trailerUrl', 'لینک تریلر'],
    ['posterUrl', 'پوستر فیلم'],
    ['urlId', 'شناسه URL'],
  ];
  for (const [publicField, sourceField] of sourceFields) {
    const value = optionalSourceText(sourceRecord, sourceField);
    if (value !== undefined) dto[publicField] = value;
  }

  const rawRating = optionalSourceText(sourceRecord, 'امتیاز');
  if (rawRating !== undefined) {
    const rating = Number.parseFloat(normalizeDigits(rawRating).replace(',', '.'));
    if (Number.isFinite(rating)) dto.rating = rating;
  }

  if (typeof content.suggested === 'boolean') {
    dto.suggested = content.suggested;
  } else {
    const suggested = optionalSourceText(sourceRecord, 'پیشنهادی');
    if (suggested !== undefined) {
      dto.suggested = ['پیشنهادی', 'بله', 'true', 'yes', '1']
        .includes(suggested.toLocaleLowerCase('fa'));
    }
  }
  if (Number.isInteger(content.releaseYear)) {
    dto.releaseYear = content.releaseYear;
  }
  const producerCountryLabels = Object.fromEntries(
    PRODUCER_COUNTRIES.map(({ id, labelFa }) => [id, labelFa]),
  );
  const effectiveCountryLabels = { ...countryLabels, ...producerCountryLabels };
  if (
    Array.isArray(content.countryIds) &&
    content.countryIds.every((id) => Object.hasOwn(effectiveCountryLabels, id))
  ) {
    dto.countries = content.countryIds.map((id) => ({
      id, labelFa: effectiveCountryLabels[id],
    }));
  }
  if (
    Array.isArray(content.genreIds) &&
    content.genreIds.every((id) => Object.hasOwn(genreLabels, id))
  ) {
    dto.genres = content.genreIds.map((id) => ({ id, labelFa: genreLabels[id] }));
  }
  if (content.kind === 'series' && isRecord(content.seriesMetadata)) {
    dto.seriesMetadata = {};
    for (const field of ['startYear', 'endYear', 'isOngoing', 'seasonsAndEpisodes']) {
      if (content.seriesMetadata[field] !== undefined) {
        dto.seriesMetadata[field] = content.seriesMetadata[field];
      }
    }
  }
  return dto;
}

module.exports = { mapCatalogSheetRow, toPublicCatalogDto };
