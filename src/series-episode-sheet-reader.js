'use strict';

const crypto = require('node:crypto');
const { parseSeriesEpisodeCode } = require('./series-episode-code');
const { mapSeriesEpisodeRecord } = require('./series-episode-record');

const REQUIRED_HEADERS = Object.freeze(['کد سریال', 'کد قسمت', 'Telegram File ID']);
const EPISODE_CODE_FIELDS = Object.freeze(['کد قسمت', 'کد سیستم', 'کد سریال']);

function resolveEpisodeLayout(headers) {
  let episodeCodeHeader;
  let parentCodeHeader;
  if (headers.includes('کد قسمت') && headers.includes('کد سریال')) {
    episodeCodeHeader = 'کد قسمت';
    parentCodeHeader = 'کد سریال';
  } else if (headers.includes('کد سیستم') && headers.includes('کد سریال مادر')) {
    episodeCodeHeader = 'کد سیستم';
    parentCodeHeader = 'کد سریال مادر';
  } else if (headers.includes('کد سریال') && headers.includes('کد سریال مادر')) {
    episodeCodeHeader = 'کد سریال';
    parentCodeHeader = 'کد سریال مادر';
  }
  const fileHeader = ['Telegram File ID', 'File ID', 'لینک تلگرام']
    .find((header) => headers.includes(header)) || null;
  const missingHeaders = [
    ...(parentCodeHeader ? [] : ['کد سریال']),
    ...(episodeCodeHeader ? [] : ['کد قسمت']),
    ...(fileHeader ? [] : ['Telegram File ID']),
  ];
  if (missingHeaders.length) {
    const error = new Error('Episode sheet columns are not configured.');
    error.code = 'EPISODE_COLUMNS_UNAVAILABLE';
    error.missingHeaders = missingHeaders;
    throw error;
  }
  return { parentCodeHeader, episodeCodeHeader, fileHeader };
}

function rowToRecord(headers, row) {
  return Object.fromEntries(headers.map((header, column) => [header, row[column] ?? '']));
}

function episodeCodeCandidate(record) {
  const field = EPISODE_CODE_FIELDS.find((candidate) =>
    typeof record?.[candidate] === 'string' && /^\d{5}\./.test(record[candidate].normalize('NFC').trim()));
  return field ? { field, code: record[field].normalize('NFC').trim() } : null;
}

function createSeriesEpisodeSheetReader({ sheetProvider } = {}) {
  if (!sheetProvider || typeof sheetProvider.readSheet !== 'function') {
    throw new TypeError('A catalog sheet reader is required.');
  }

  async function readAllEpisodes() {
    const snapshot = await sheetProvider.readSheet('سریال');
    if (!snapshot || !Array.isArray(snapshot.headers) || !Array.isArray(snapshot.rows)) {
      throw new TypeError('Invalid series sheet snapshot.');
    }
    const headers = snapshot.headers;
    const { parentCodeHeader, fileHeader } = resolveEpisodeLayout(headers);
    const records = snapshot.rows.map((row, index) => ({
      rowNumber: index + 2,
      record: rowToRecord(headers, row),
    }));

    const parentTitleByCode = new Map();
    const legacyParentHeader = parentCodeHeader === 'کد سریال'
      ? 'کد سریال'
      : (headers.includes('کد سیستم') ? 'کد سیستم' : parentCodeHeader);
    for (const { record } of records) {
      const candidateCode = String(record[legacyParentHeader] ?? '').normalize('NFC').trim();
      const title = typeof record['اسم فیلم'] === 'string' ? record['اسم فیلم'].trim() : '';
      if (!episodeCodeCandidate(record) && /^\d{5}$/.test(candidateCode) && title) {
        parentTitleByCode.set(candidateCode, title);
      }
    }

    const candidates = [];
    const invalidRows = [];
    for (const { rowNumber, record } of records) {
      const codeCandidate = episodeCodeCandidate(record);
      if (!codeCandidate) continue;
      const rawCode = codeCandidate.code;
      try {
        const parsed = parseSeriesEpisodeCode(rawCode);
        if (!parsed) throw new TypeError('Invalid episode code.');
        const episode = mapSeriesEpisodeRecord(record);
        if (!parentTitleByCode.has(episode.parentSeriesCode)) {
          throw new TypeError('Parent series row was not found.');
        }
        const fileValue = String(record[fileHeader] ?? '').trim();
        candidates.push(Object.freeze({
          ...episode,
          seriesCode: episode.parentSeriesCode,
          seriesTitle: parentTitleByCode.get(episode.parentSeriesCode),
          episodeCode: episode.systemCode,
          episodeTitle: episode.episodeTitle || 'بدون عنوان',
          rowNumber,
          sourceVersion: crypto.createHash('sha256').update(JSON.stringify(record)).digest('base64url'),
          hasTelegramFile: Boolean(fileValue),
        }));
      } catch {
        const parentValue = String(record[parentCodeHeader] ?? '').normalize('NFC').trim();
        if (/^\d{5}$/.test(parentValue) || /^\d{5}\./.test(rawCode)) {
          invalidRows.push(Object.freeze({ rowNumber, systemCode: rawCode }));
        }
      }
    }

    const counts = new Map();
    for (const episode of candidates) {
      counts.set(episode.episodeCode, (counts.get(episode.episodeCode) || 0) + 1);
    }
    const episodes = candidates.filter((episode) => {
      if (counts.get(episode.episodeCode) === 1) return true;
      invalidRows.push(Object.freeze({ rowNumber: episode.rowNumber, systemCode: episode.episodeCode }));
      return false;
    });
    episodes.sort((a, b) =>
      a.seriesCode.localeCompare(b.seriesCode) || a.season - b.season || a.episode - b.episode);
    invalidRows.sort((a, b) => a.rowNumber - b.rowNumber);
    return { episodes, invalidRows };
  }

  return Object.freeze({
    async listEpisodes(parentSeriesCode) {
      if (typeof parentSeriesCode !== 'string' || !/^\d{5}$/.test(parentSeriesCode)) {
        throw new TypeError('Invalid parent series code.');
      }
      const result = await readAllEpisodes();
      return Object.freeze({
        episodes: Object.freeze(result.episodes.filter((episode) => episode.seriesCode === parentSeriesCode)),
        invalidRows: Object.freeze(result.invalidRows.filter((row) => row.systemCode.slice(0, 5) === parentSeriesCode)),
      });
    },
    async getEpisode(episodeCode) {
      if (typeof episodeCode !== 'string' || !/^\d{5}\.\d{2}\.\d{2}$/.test(episodeCode)) {
        throw new TypeError('Invalid episode code.');
      }
      const all = await readAllEpisodes();
      const projected = all.episodes.find((item) => item.episodeCode === episodeCode);
      if (!projected) return null;
      const snapshot = await sheetProvider.readSheet('سریال');
      if (!snapshot || !Array.isArray(snapshot.headers) || !Array.isArray(snapshot.rows)) {
        throw new TypeError('Invalid series sheet snapshot.');
      }
      const { fileHeader } = resolveEpisodeLayout(snapshot.headers);
      const matches = snapshot.rows.map((row, rowIndex) => ({
        rowNumber: rowIndex + 2,
        record: rowToRecord(snapshot.headers, row),
      })).filter(({ record }) => episodeCodeCandidate(record)?.code === episodeCode);
      if (matches.length !== 1) return null;
      const { rowNumber, record } = matches[0];
      const episode = mapSeriesEpisodeRecord(record);
      return Object.freeze({
        episodeCode,
        seriesCode: episode.parentSeriesCode,
        seriesTitle: projected.seriesTitle,
        season: episode.season,
        episode: episode.episode,
        episodeTitle: episode.episodeTitle || 'بدون عنوان',
        sourceRowNumber: rowNumber,
        sourceVersion: crypto.createHash('sha256').update(JSON.stringify(record)).digest('base64url'),
        fileHeader,
        fields: Object.freeze({
          title: String(record['اسم فیلم'] ?? ''),
          country: String(record['سازنده'] ?? ''),
          telegramFileId: String(record[fileHeader] ?? ''),
        }),
      });
    },
    async listAllEpisodes() {
      const result = await readAllEpisodes();
      const episodes = result.episodes.map((episode) => {
        const { telegramFileId, telegramUrl, ...safeEpisode } = episode;
        return Object.freeze(safeEpisode);
      });
      return Object.freeze({ episodes: Object.freeze(episodes), invalidRows: Object.freeze(result.invalidRows) });
    },
  });
}

module.exports = { createSeriesEpisodeSheetReader, REQUIRED_HEADERS };
