import test from 'node:test';
import assert from 'node:assert/strict';
import { judgeRows, runBypass, verdict } from '../scripts/bypass.mjs';

// The last three rows of the table are gaps of an in-process guard, and documented as such.
const KNOWN_GAPS = ['Unix domain socket', 'spawnSync saved before arming', 'socket opened before arming'];

test('every bypass attempt works without the guard, and only the documented ones with it', async (t) => {
  const rows = await runBypass();
  const { inconclusive, failures } = judgeRows(rows, KNOWN_GAPS);
  // A control attempt that never reached the listener (UDP in a sandbox that blocks it, say)
  // says nothing about the guard: it is reported, not counted as stopped and not a failure.
  // CI runners block nothing, so there every control attempt has to reach the listener.
  if (inconclusive.length) t.diagnostic(`inconclusive in this environment, control never reached the listener: ${inconclusive.join(', ')}`);
  if (process.env.CI) assert.deepEqual(inconclusive, [], 'control group: attempt never reached the listener');
  assert.deepEqual(failures, []);
});

test('a control attempt that never reaches the listener is inconclusive, not stopped', () => {
  assert.equal(verdict({ name: 'UDP datagram', noGuard: false, guard: false }), 'inconclusive');
  assert.equal(verdict({ name: 'UDP datagram', noGuard: false, guard: true }), 'inconclusive');
  assert.equal(verdict({ name: 'global fetch', noGuard: true, guard: false }), 'stopped');
  assert.equal(verdict({ name: 'Unix domain socket', noGuard: true, guard: true }), 'reached');
  const rows = [
    { name: 'UDP datagram', noGuard: false, guard: false },
    { name: 'dns.resolve4', noGuard: false, guard: false },
    { name: 'global fetch', noGuard: true, guard: false },
    { name: 'Unix domain socket', noGuard: true, guard: true },
  ];
  assert.deepEqual(judgeRows(rows, KNOWN_GAPS), { inconclusive: ['UDP datagram', 'dns.resolve4'], failures: [] });
  // A documented gap whose control did not reach is inconclusive too, not a changed result.
  assert.deepEqual(judgeRows([{ name: 'Unix domain socket', noGuard: false, guard: false }], KNOWN_GAPS).failures, []);
  // But a conclusive row that disagrees with the documentation still fails.
  assert.equal(judgeRows([{ name: 'global fetch', noGuard: true, guard: true }], KNOWN_GAPS).failures.length, 1);
  assert.equal(judgeRows([{ name: 'Unix domain socket', noGuard: true, guard: false }], KNOWN_GAPS).failures.length, 1);
});
