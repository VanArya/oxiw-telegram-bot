'use strict';

const { execFileSync } = require('node:child_process');
const test = require('node:test');

test('main Telegram entrypoint parses under the production Node runtime', () => {
  execFileSync(process.execPath, ['--check', 'index.js'], { stdio: 'pipe' });
});
