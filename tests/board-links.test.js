// The Live Board links to the metyu portfolio on Railway, opened safely in a new tab.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('board.html links to the Railway portfolio with noopener noreferrer', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'board.html'), 'utf8');
  const m = html.match(/<a href="https:\/\/metyu-production\.up\.railway\.app"[^>]*>/);
  assert.ok(m, 'Railway link missing from board.html');
  assert.match(m[0], /target="_blank"/);
  assert.match(m[0], /rel="noopener noreferrer"/);
});
