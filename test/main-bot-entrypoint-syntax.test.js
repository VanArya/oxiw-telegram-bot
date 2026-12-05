'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

test('main bot entrypoint parses without executing external integrations', () => {
  const entrypoint = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  assert.doesNotThrow(() => new vm.Script(entrypoint, { filename: 'index.js' }));
});

const assert = require('node:assert/strict');
