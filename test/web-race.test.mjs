import test from 'node:test';
import assert from 'node:assert/strict';
import { summarize } from '../scripts/web-race.mjs';

const visits = (page, ok, seconds, failed = 0, direct = ['refused'], winner = 2) => [
  ...Array.from({ length: ok }, () => ({ page, outcome: 'ok', seconds, direct, log: page === 'new' ? [`tunnel ${winner}: answered first`] : [] })),
  ...Array.from({ length: failed }, () => ({ page, outcome: 'fail', seconds: 1, direct })),
];

test('web comparison: a failed visit counts as an endless wait, not a short one', () => {
  const { now, no } = summarize([...visits('old', 20, 60), ...visits('new', 9, 5, 11)]);
  assert.equal(now.median, Infinity);
  assert.equal(now.slow, 11);
  assert.equal(no.length, 3);
  assert.equal(summarize([...visits('old', 1, 60), ...visits('new', 1, 10), ...visits('new', 1, 20)]).now.median, 15);
});

test('web comparison: the rule needs enough visits, no leak, no lower success rate, a like median and fewer slow visits', () => {
  const old = [...visits('old', 17, 14), ...visits('old', 3, 140)];
  assert.deepEqual(summarize([...old, ...visits('new', 19, 16), ...visits('new', 1, 70)]).no, []);
  assert.match(summarize([...old, ...visits('new', 18, 14), ...visits('new', 2, 70)]).no[0], /2 fewer visits over 60 s/);
  assert.match(summarize([...old, ...visits('new', 20, 17)]).no[0], /more than 2 s longer/);
  assert.match(summarize([...old, ...visits('new', 19, 14, 1)]).no[0], /less often/);
  assert.match(summarize([...old, ...visits('new', 17, 14)]).no[0], /fewer than 18/);
  assert.match(summarize([...old, ...visits('new', 20, 14, 0, ['refused', 'LEAK'])]).no[0], /not refused/);
  assert.match(summarize([...visits('old', 20, 14), ...visits('new', 20, 14)]).no[0], /2 fewer/, 'nothing slow to improve on: not shown to be better');
  assert.deepEqual(summarize([...old, ...visits('new', 20, 14, 0, ['refused'], 1)]).no, ['no visit to the new page was answered by a tunnel after the first'], 'then the difference is chance');
  assert.equal(summarize([{ page: 'new', outcome: 'check broke' }]).now.broke, 1);
});
