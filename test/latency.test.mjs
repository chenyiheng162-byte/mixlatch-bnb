import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { END, START, load, median, percentile, summarize, tables } from '../scripts/latency-summary.mjs';

test('median and nearest-rank p95', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 3); // 2.5, rounded
  assert.equal(percentile(Array.from({ length: 20 }, (_, i) => i + 1), 95), 19);
  assert.equal(percentile([7], 95), 7);
  assert.equal(median([]), null);
});

test('failed requests and failed rounds are counted, not dropped', () => {
  const rounds = [
    { at: 'a', planned: 2, flowNames: ['f'], flows: { f: { url: 'h', clear: [{ ok: true, ms: 10 }], mix: [{ ok: true, ms: 100 }, { ok: false, ms: 45000 }] } } },
    { at: 'b', planned: 2, flowNames: ['f'], flows: {}, setupError: 'timed out' },
  ];
  assert.deepEqual(summarize(rounds), [{ name: 'f', host: 'h', direct: 10, median: 100, p95: 100, ok: 1, attempted: 2, planned: 4 }]);
});

test('the tables in the routing report are what the committed raw files give', () => {
  const report = readFileSync(new URL('../docs/ROUTING_REPORT.md', import.meta.url), 'utf8');
  const block = report.split(START)[1]?.split(END)[0];
  assert.equal(block, `\n${tables(load(new URL('../docs/latency', import.meta.url).pathname))}\n`);
});
