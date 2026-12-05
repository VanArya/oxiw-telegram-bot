'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createSeriesEpisodeSheetReader } = require('../src/series-episode-sheet-reader');

const headers = ['اسم فیلم', 'نوع', 'سازنده', 'کد سریال', 'کد قسمت', 'Telegram File ID'];
function readerFor(rows) {
  return createSeriesEpisodeSheetReader({
    sheetProvider: {
      async readSheet(name) {
        assert.equal(name, 'سریال');
        return { headers, rows: rows.map((row) => [...row]) };
      },
    },
  });
}

test('reports malformed episode codes that previously disappeared from diagnostics', async () => {
  const reader = readerFor([
    ['سریال مادر', 'سریال', 'ایران', '70711', '', ''],
    ['قسمت با کد خراب', 'قسمت', 'ایران', '70711', '70711.1.03', 'fake-file'],
  ]);
  const result = await reader.listEpisodes('70711');
  assert.deepEqual(result.episodes, []);
  assert.deepEqual(result.invalidRows, [{ rowNumber: 3, systemCode: '70711.1.03' }]);
});

test('excludes orphan episode rows and reports their source identity', async () => {
  const reader = readerFor([
    ['قسمت یتیم', 'قسمت', 'آمریکا', '80808', '80808.01.01', 'fake-file'],
  ]);
  const result = await reader.listEpisodes('80808');
  assert.deepEqual(result.episodes, []);
  assert.deepEqual(result.invalidRows, [{ rowNumber: 2, systemCode: '80808.01.01' }]);
});

test('excludes all rows sharing a duplicate episode identity and reports each row', async () => {
  const reader = readerFor([
    ['سریال مادر', 'سریال', 'ایران', '70711', '', ''],
    ['قسمت اول', 'قسمت', 'ایران', '70711', '70711.01.01', 'fake-a'],
    ['قسمت تکراری', 'قسمت', 'ایران', '70711', '70711.01.01', 'fake-b'],
  ]);
  const result = await reader.listEpisodes('70711');
  assert.deepEqual(result.episodes, []);
  assert.deepEqual(result.invalidRows, [
    { rowNumber: 3, systemCode: '70711.01.01' },
    { rowNumber: 4, systemCode: '70711.01.01' },
  ]);
  assert.equal(await reader.getEpisode('70711.01.01'), null);
});
