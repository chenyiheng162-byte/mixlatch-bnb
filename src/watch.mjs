import { spawn } from 'node:child_process';
import { once } from 'node:events';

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
// `maxRuns` bounds one-shot commands: after that many dead tunnels they give up with exit code 1.
export async function supervise(run, { onRestart, sleep = delay, maxDelayMs = 60_000, maxRuns = Infinity } = {}) {
  let quick = 0;
  for (let runs = 1; ; runs++) {
    const started = Date.now();
    const code = await run();
    if (code !== EXIT_REBUILD) return code;
    if (runs >= maxRuns) return 1;
    quick = Date.now() - started < 120_000 ? quick + 1 : 0;
    const wait = Math.min(maxDelayMs, 5000 * 2 ** quick);
    onRestart?.(wait);
    await sleep(wait);
  }
}

// Runs `script` again in a child process until it stops asking for a new tunnel.
// `stopCode` is the exit code after Ctrl-C: 0 for `watch`, where that is the normal end, and
// 130 for commands that were cut short. `onCrash` returns the exit code for a worker killed by a
// crash signal; the default starts again, which is wrong for a worker that may have sent something.
export async function inWorkers(script, { stopCode = 130, onCrash = () => EXIT_REBUILD, ...options } = {}) {
  if (process.env.MIXLATCH_WORKER) throw new Error('a worker must not start workers');
  let child;
  let stopping = false;
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { stopping = true; if (!child?.kill(signal)) process.exit(stopCode); });
  return supervise(async () => {
    child = spawn(process.execPath, [...process.execArgv, script, ...process.argv.slice(2)], { stdio: 'inherit', env: { ...process.env, MIXLATCH_WORKER: '1' } });
    const [code, signal] = await once(child, 'exit');
    child = undefined;
    if (stopping) return stopCode;
    return code ?? onCrash(signal);
  }, options);
}
