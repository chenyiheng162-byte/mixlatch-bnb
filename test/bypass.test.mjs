import test from 'node:test';
import assert from 'node:assert/strict';
import { runBypass } from '../scripts/bypass.mjs';

// The last three rows of the table are gaps of an in-process guard, and documented as such.
const KNOWN_GAPS = ['Unix domain socket', 'spawnSync saved before arming', 'socket opened before arming'];

test('every bypass attempt works without the guard, and only the documented ones with it', async () => {
  const rows = await runBypass();
  assert.deepEqual(rows.filter((r) => !r.noGuard).map((r) => r.name), [], 'control group: attempt never reached the listener');
  assert.deepEqual(rows.filter((r) => r.guard).map((r) => r.name), KNOWN_GAPS);
});
