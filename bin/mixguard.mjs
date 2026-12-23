#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { getAddress } from 'viem';
import { openMixnet } from '../src/mixnet.mjs';
import { armGuard } from '../src/guard.mjs';
import { createMixRpc } from '../src/transport.mjs';
import { createRpcServer } from '../src/serve.mjs';
import { watchLoop, supervise, EXIT_REBUILD } from '../src/watch.mjs';
import { CHAINS, walletStatus, broadcast, waitForReceipt } from '../src/bnb.mjs';

const [cmd, chain = 'bsc-testnet', arg] = process.argv.slice(2);
const usage = () => {
  console.error('usage: mixguard status|watch <bsc|bsc-testnet|opbnb> <address>\n       mixguard broadcast <chain> <signed raw tx>\n       mixguard serve <chain> [port, default 8545]');
  process.exit(2);
};
if (!['status', 'watch', 'broadcast', 'serve'].includes(cmd) || !Object.hasOwn(CHAINS, chain) || (!arg && cmd !== 'serve')) usage();
if (cmd === 'status' || cmd === 'watch') { try { getAddress(arg); } catch { usage(); } }
const port = Number(arg ?? 8545);
if (cmd === 'serve' && !(Number.isInteger(port) && port > 0 && port < 65536)) usage();

const say = (s) => console.error(`[mixguard] ${cmd === 'watch' ? `${new Date().toISOString()} ` : ''}${s}`);

// `watch` runs in a child process so that a dead tunnel can be replaced by a new one.
if (cmd === 'watch' && !process.env.MIXGUARD_WORKER) {
  let child;
  let stopping = false;
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { stopping = true; if (!child?.kill(signal)) process.exit(0); });
  process.exit(await supervise(async () => {
    child = spawn(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit', env: { ...process.env, MIXGUARD_WORKER: '1' } });
    const [code] = await once(child, 'exit');
    child = undefined;
    if (stopping) return 0;
    return code ?? EXIT_REBUILD; // killed by a crash signal: start again
  }, { onRestart: (ms) => say(`rebuilding the tunnel in ${ms / 1000} s; nothing is sent meanwhile`) }));
}

say('opening mixnet tunnel');
let net;
try { net = await openMixnet(); }
catch (e) {
  say(`tunnel failed: ${e.message ?? e}`);
  process.exit(cmd === 'watch' ? EXIT_REBUILD : 1);
}
// listen first: binding an address does a local name lookup, which the guard would refuse
let server;
if (cmd === 'serve') {
  server = createRpcServer({ request: (call) => rpc.request(call) });
  server.listen(port, '127.0.0.1');
  try { await once(server, 'listening'); } catch (e) { say(e.message); process.exit(1); }
}
const guard = armGuard();
say('tunnel up, clearnet guard armed');
const rpc = createMixRpc({
  endpoints: CHAINS[chain].endpoints, fetch: net.fetch,
  onAttempt: (a) => say(`${a.method} via mixnet ${new URL(a.url).host}: ${a.ok ? 'ok' : a.error} (${a.ms} ms)`),
});

try {
  if (cmd === 'serve') {
    say(`JSON-RPC for ${chain} on http://127.0.0.1:${port} (Ctrl-C to stop)`);
    process.on('SIGINT', () => { say(`blocked clearnet attempts: ${guard.blocked.length}`); process.exit(0); });
    await once(server, 'close');
  } else if (cmd === 'broadcast') {
    const started = Date.now();
    const hash = await broadcast(rpc, arg);
    const sendMs = Date.now() - started;
    say(`accepted ${hash} after ${sendMs} ms, waiting for a block`);
    const receipt = await waitForReceipt(rpc, hash);
    console.log(JSON.stringify({ chain, ...receipt, sendMs, confirmedMs: Date.now() - started }));
    if (!receipt.success) throw new Error('transaction reverted');
  } else {
    let last;
    let polls = 0;
    let good = 0;
    const poll = async () => {
      const n = ++polls;
      const started = Date.now();
      const s = await walletStatus(rpc, chain, arg);
      good++;
      say(`poll ${n}: ok, block ${s.block} (${Date.now() - started} ms; ${good}/${n} polls ok, clearnet attempts blocked: ${guard.blocked.length})`);
      const holdings = JSON.stringify([s.native, s.tokens]);
      if (holdings !== last) console.log(JSON.stringify(s));
      last = holdings;
    };
    if (cmd === 'status') await poll();
    else {
      const code = await watchLoop({
        poll, pollMs: Number(process.env.MIXGUARD_POLL_MS ?? 30_000),
        onError: (e, failures) => say(`poll ${polls}: failed (${failures} in a row): ${e.message}`),
      });
      process.exit(code);
    }
  }
  say(`blocked clearnet attempts: ${guard.blocked.length}`);
  process.exit(0);
} catch (e) {
  say(e.message);
  process.exit(1);
}
