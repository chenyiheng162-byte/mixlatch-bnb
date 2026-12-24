// Long-running watch. One bad round trip is retried with a growing delay. After
// several in a row the tunnel is taken to be dead; the guard forbids reconnecting
// inside this process, so it exits and the supervisor starts a fresh one. The
// supervisor itself makes no network connection, so a rebuild cannot leak.
export const EXIT_REBUILD = 75;

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

export async function watchLoop({ poll, pollMs = 30_000, maxFailures = 2, rounds = Infinity, onError, sleep = delay }) {
  let failures = 0;
  for (let i = 0; i < rounds; i++) {
    try {
      await poll();
      failures = 0;
    } catch (e) {
      // a failed route or an error reply from a node is worth retrying; a wrong chain or a bug is not
      if (e.name !== 'MixRouteError' && !Number.isInteger(e.code)) throw e;
      failures++;
      onError?.(e, failures);
      if (failures >= maxFailures) return EXIT_REBUILD;
    }
    // jittered so the polling rhythm is less of a signature
    await sleep(pollMs * (1 + failures + Math.random()));
  }
  return 0;
}

// Restarts `run` (which resolves to an exit code) for as long as it asks for a rebuild.
export async function supervise(run, { onRestart, sleep = delay, maxDelayMs = 60_000 } = {}) {
  let quick = 0;
  for (;;) {
    const started = Date.now();
    const code = await run();
    if (code !== EXIT_REBUILD) return code;
    quick = Date.now() - started < 120_000 ? quick + 1 : 0;
    const wait = Math.min(maxDelayMs, 5000 * 2 ** quick);
    onRestart?.(wait);
    await sleep(wait);
  }
}
