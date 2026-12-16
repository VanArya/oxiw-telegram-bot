'use strict';

const ERROR_CODES = Object.freeze({
  sheets: Object.freeze([
    'SHEETS_AUTHENTICATION', 'SHEETS_PERMISSION', 'SHEETS_NOT_FOUND',
    'SHEETS_NETWORK', 'SHEETS_UNKNOWN', 'SHEETS_DATA_VALIDATION',
  ]),
  firestore: Object.freeze([
    'FIRESTORE_AUTHENTICATION', 'FIRESTORE_PERMISSION', 'FIRESTORE_NETWORK',
    'FIRESTORE_DATA_VALIDATION', 'FIRESTORE_UNKNOWN',
  ]),
  catalog: Object.freeze(['CATALOG_UNEXPECTED']),
});

const VALID_STAGES = new Set([
  'sheet_read',
  'sheet_response_validation',
  'sheet_snapshot_validation',
  'sheet_row_mapping',
  'sheet_identity_validation',
  'metadata_read',
  'category_read',
  'taxonomy_read',
  'metadata_validation',
  'category_validation',
  'taxonomy_validation',
  'request_handler',
  'payment_sheet_read',
  'payment_sheet_response_validation',
  'payment_sheet_update',
  'payment_sheet_append',
]);

const MAPPING_SHEETS = new Set(['سینمایی', 'سریال']);
const MAPPING_FIELDS = new Set([
  'system_code', 'title', 'movie_year', 'series_start_year',
  'series_end_year', 'series_year_range', 'unknown',
]);

function isValidMappingDiagnostic(stage, context) {
  return stage === 'sheet_row_mapping' &&
    context !== null && typeof context === 'object' && !Array.isArray(context) &&
    MAPPING_SHEETS.has(context.sheetName) &&
    Number.isSafeInteger(context.rowNumber) && context.rowNumber >= 2 && context.rowNumber <= 10000000 &&
    MAPPING_FIELDS.has(context.field);
}

class CatalogDependencyError extends Error {
  constructor({ dependency, stage, errorCode, message, diagnosticContext, causeDiagnostic }) {
    if (!ERROR_CODES[dependency]?.includes(errorCode) || !VALID_STAGES.has(stage)) {
      throw new TypeError('Invalid catalog dependency error.');
    }
    if (diagnosticContext !== undefined && !isValidMappingDiagnostic(stage, diagnosticContext)) {
      throw new TypeError('Invalid catalog diagnostic context.');
    }
    super(message);
    this.name = 'CatalogDependencyError';
    this.dependency = dependency;
    this.stage = stage;
    this.errorCode = errorCode;
    if (causeDiagnostic && typeof causeDiagnostic === 'object') {
      this.causeDiagnostic = Object.freeze({
        name: typeof causeDiagnostic.name === 'string' ? causeDiagnostic.name.slice(0, 60) : '',
        code: typeof causeDiagnostic.code === 'string' ? causeDiagnostic.code.slice(0, 80) : '',
        ...(Number.isInteger(causeDiagnostic.status) ? { status: causeDiagnostic.status } : {}),
      });
    }
    if (diagnosticContext !== undefined) {
      this.diagnosticContext = Object.freeze({
        sheetName: diagnosticContext.sheetName,
        rowNumber: diagnosticContext.rowNumber,
        field: diagnosticContext.field,
      });
    }
  }
}

const ERROR_NESTED_KEYS = Object.freeze([
  'cause', 'error', 'errorInfo', 'details', 'metadata', 'response',
  'status', 'statusCode', 'code',
]);

function errorNodes(error) {
  const nodes = [];
  const seen = new Set();
  const queue = [{ value: error, depth: 0 }];
  while (queue.length && nodes.length < 24) {
    const current = queue.shift();
    const value = current?.value;
    if (!value || (typeof value !== 'object' && typeof value !== 'function') ||
        seen.has(value) || current.depth > 4) continue;
    seen.add(value);
    nodes.push(value);
    for (const key of ERROR_NESTED_KEYS) {
      let nested;
      try { nested = value[key]; } catch { continue; }
      if (nested && (typeof nested === 'object' || typeof nested === 'function')) {
        queue.push({ value: nested, depth: current.depth + 1 });
      }
    }
  }
  return nodes;
}

function normalizeStatusCode(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const text = String(value).trim().toUpperCase();
  const canonical = text.match(/(?:^|\\b)(UNAUTHENTICATED|PERMISSION_DENIED|NOT_FOUND|UNAVAILABLE|DEADLINE_EXCEEDED)(?:$|\\b)/);
  if (canonical) return canonical[1];
  const grpcNumber = text.match(/(?:^|\\b)(16|7|5|14|4)(?:$|\\b)/);
  if (grpcNumber) return grpcNumber[1];
  return text.replace(/[\\s-]+/g, '_');
}

function safeStatus(error) {
  for (const node of errorNodes(error)) {
    const status = node?.response?.status ?? node?.status ?? node?.statusCode;
    if (Number.isInteger(status)) return status;
  }
  return undefined;
}

function safeErrorCode(error) {
  for (const node of errorNodes(error)) {
    const code = normalizeStatusCode(node?.code ?? node?.status ?? node?.message);
    if (code) return code;
  }
  return '';
}

function isNetworkFailure(error) {
  const code = safeErrorCode(error);
  return [
    'ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT',
    'ECONNABORTED', 'EPIPE', 'UND_ERR_CONNECT_TIMEOUT', 'UNAVAILABLE',
    'DEADLINE_EXCEEDED', '4', '14',
  ].includes(code);
}

function classifyGoogleApiFailure(dependency, error) {
  if (dependency !== 'sheets' && dependency !== 'firestore') return undefined;
  const status = safeStatus(error);
  const code = safeErrorCode(error);
  if (status === 401 || code === 'UNAUTHENTICATED' || code === '16') {
    return `${dependency.toUpperCase()}_AUTHENTICATION`;
  }
  if (status === 403 || code === 'PERMISSION_DENIED' || code === '7') {
    return `${dependency.toUpperCase()}_PERMISSION`;
  }
  if (dependency === 'sheets' && (status === 404 || code === 'NOT_FOUND' || code === '5')) {
    return 'SHEETS_NOT_FOUND';
  }
  if (dependency === 'firestore' && (status === 404 || code === 'NOT_FOUND' || code === '5')) {
    return 'FIRESTORE_DATA_VALIDATION';
  }
  if ((status === 429 || status >= 500) || isNetworkFailure(error)) {
    return `${dependency.toUpperCase()}_NETWORK`;
  }
  return `${dependency.toUpperCase()}_UNKNOWN`;
}

function createCatalogDependencyError(options) {
  return new CatalogDependencyError(options);
}

function safeErrorDiagnostic(error) {
  const nodes = errorNodes(error);
  const root = nodes[0];
  const rawCode = nodes.map((node) => node?.code ?? node?.status).find((value) =>
    typeof value === 'string' || typeof value === 'number');
  const status = safeStatus(error);
  const name = typeof root?.name === 'string' ? root.name.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 60) : '';
  const code = rawCode === undefined ? safeErrorCode(error) : normalizeStatusCode(rawCode);
  return Object.freeze({ name, code: code.slice(0, 80), ...(status === undefined ? {} : { status }) });
}

function classifyCatalogDependencyError(dependency, stage, error, message) {
  if (error instanceof CatalogDependencyError) return error;
  return createCatalogDependencyError({
    dependency,
    stage,
    errorCode: classifyGoogleApiFailure(dependency, error),
    message,
    causeDiagnostic: safeErrorDiagnostic(error),
  });
}

function createCatalogDataValidationError(dependency, stage, message, diagnosticContext) {
  if (dependency !== 'sheets' && dependency !== 'firestore') {
    throw new TypeError('Invalid catalog data dependency.');
  }
  return createCatalogDependencyError({
    dependency,
    stage,
    errorCode: `${dependency.toUpperCase()}_DATA_VALIDATION`,
    message,
    diagnosticContext,
  });
}

module.exports = {
  CatalogDependencyError,
  ERROR_CODES,
  VALID_STAGES,
  classifyCatalogDependencyError,
  classifyGoogleApiFailure,
  createCatalogDataValidationError,
  createCatalogDependencyError,
};
