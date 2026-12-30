#!/usr/bin/env node
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { openMixnet } from '../src/mixnet.mjs';
import { armGuard } from '../src/guard.mjs';
import { createMixRpc } from '../src/transport.mjs';
import { createRpcServer } from '../src/serve.mjs';
import { watchLoop, inWorkers, EXIT_REBUILD } from '../src/watch.mjs';
import { CHAINS, readAddress, walletStatus, broadcast, waitForReceipt } from '../src/bnb.mjs';

const [cmd, chain = 'bsc-testnet', arg] = process.argv.slice(2);
const usage = () => {
  console.error('usage: mixlatch status|watch <bsc|bsc-testnet|opbnb> <address>\n       mixlatch broadcast <chain> <signed raw tx>\n       mixlatch serve <chain> [port, default 8545, or the path of a Unix socket]');
  process.exit(2);
};
if (!['status', 'watch', 'broadcast', 'serve'].includes(cmd) || !Object.hasOwn(CHAINS, chain) || (!arg && cmd !== 'serve')) usage();
let address;
if (cmd === 'status' || cmd === 'watch') {
  try { address = readAddress(arg); }
  catch (e) { console.error(`[mixlatch] ${e.message}; check it for a typo`); usage(); }
}
// "30s" would read as NaN, and a timer given NaN fires at once: the node would be polled without pause.
const pollMs = Number(process.env.MIXLATCH_POLL_MS || 30_000);
if (cmd === 'watch' && !(pollMs >= 1 && pollMs <= 86_400_000)) {
  console.error('[mixlatch] MIXLATCH_POLL_MS is a number of milliseconds, for example 30000');
  process.exit(2);
}
const socketPath = cmd === 'serve' && arg?.includes('/') ? arg : undefined;
const port = Number(arg ?? 8545);
if (cmd === 'serve' && !socketPath && !(Number.isInteger(port) && port > 0 && port < 65536)) usage();

// Refused before a tunnel is opened, so a typo (or a pasted key) does not cost a minute and end
// in "it may still have been sent".
if (cmd === 'broadcast' && !/^0x([0-9a-fA-F]{2}){60,}$/.test(arg)) {
  console.error('[mixlatch] not a signed raw transaction; nothing was sent');
  process.exit(2);
}
// a worker's way of saying "it is in a block and it failed", which the parent reports as exit code 1
const REVERTED = 3;
// and of saying "the node turned it down": also exit code 1, without "it may still have been sent"
const REFUSED = 4;

const say = (s) => console.error(`[mixlatch] ${cmd === 'watch' ? `${new Date().toISOString()} ` : ''}${s}`);

// Every command but `serve` runs in a child process, so that a dead tunnel can be replaced
// by a new one. `watch` does that for ever; `status` and `broadcast` are safe to repeat
// (a signed transaction has one hash) and get a few tunnels.
const worker = Boolean(process.env.MIXLATCH_WORKER);
if (cmd !== 'serve' && !worker) {
  const code = await inWorkers(fileURLToPath(import.meta.url), {
    stopCode: cmd === 'watch' ? 0 : 130,
    maxRuns: cmd === 'watch' ? Infinity : Number(process.env.MIXLATCH_TUNNELS) || 3,
    onRestart: (ms) => say(`rebuilding the tunnel in ${ms / 1000} s; nothing is sent meanwhile`),
  });
  if (cmd === 'broadcast' && (code === REVERTED || code === REFUSED)) process.exit(1);
  if (code && cmd === 'broadcast') say('not confirmed; it may still have been sent. It is safe to run the same command again.');
  process.exit(code);
}

say('opening mixnet tunnel');
let net;
try { net = await openMixnet(); }
catch (e) {
  say(`tunnel failed: ${e.message ?? e}`);
  process.exit(worker ? EXIT_REBUILD : 1);
}
// listen first: binding an address does a local name lookup, which the guard would refuse
let server;
if (cmd === 'serve') {
  server = createRpcServer({ request: (call) => rpc.request(call) });
  if (socketPath) server.listen(socketPath); else server.listen(port, '127.0.0.1');
  try { await once(server, 'listening'); } catch (e) { say(e.message); process.exit(1); }
}
const guard = armGuard();
say('tunnel up, clearnet guard armed');
const rpc = createMixRpc({
  endpoints: CHAINS[chain].endpoints, fetch: net.fetch,
  // one-shot commands move to a new tunnel sooner instead of asking a silent one four times
  attempts: cmd === 'status' || cmd === 'broadcast' ? 2 : 4,
  onAttempt: (a) => say(`${a.method} via mixnet ${new URL(a.url).host}: ${a.ok ? 'ok' : a.error} (${a.ms} ms)`),
});

try {
  if (cmd === 'serve') {
    // close() removes a Unix socket; left behind, it would make the next start on that path fail
    const stop = () => { server.close(); say(`blocked clearnet attempts: ${guard.blocked.length}`); process.exit(0); };
    process.on('SIGINT', stop).on('SIGTERM', stop);
    say(`JSON-RPC for ${chain} on ${socketPath ?? `http://127.0.0.1:${port}`} (Ctrl-C to stop)`);
    await once(server, 'close');
  } else if (cmd === 'broadcast') {
    const started = Date.now();
    let hash;
    try { hash = await broadcast(rpc, arg); }
    catch (e) {
      // As on the web page: an error reply from the node is a refusal. "nonce too low" is not
      // enough to tell, because an earlier copy may have used the nonce. Nor is -32005 (rate limit).
      if (e.name === 'MixRouteError' || !Number.isInteger(e.code) || e.code === -32005 || /nonce too low/i.test(e.message)) throw e;
      say(`the node refused it: ${e.message}`);
      process.exit(REFUSED);
    }
    const sendMs = Date.now() - started;
    say(`accepted ${hash} after ${sendMs} ms, waiting for a block`);
    const receipt = await waitForReceipt(rpc, hash);
    console.log(JSON.stringify({ chain, ...receipt, sendMs, confirmedMs: Date.now() - started }));
    if (!receipt.success) { say('transaction reverted: it is in a block and failed, so sending it again will not help'); process.exit(REVERTED); }
  } else {
    let last;
    let polls = 0;
    let good = 0;
    const poll = async () => {
      const n = ++polls;
      const started = Date.now();
      const s = await walletStatus(rpc, chain, address);
      good++;
      say(`poll ${n}: ok, block ${s.block} (${Date.now() - started} ms; ${good}/${n} polls ok, clearnet attempts blocked: ${guard.blocked.length})`);
      const holdings = JSON.stringify([s.native, s.tokens]);
      if (holdings !== last) console.log(JSON.stringify(s));
      last = holdings;
    };
    if (cmd === 'status') await poll();
    else {
      const code = await watchLoop({
        poll, pollMs,
        onError: (e, failures) => say(`poll ${polls}: failed (${failures} in a row): ${e.message}`),
      });
      process.exit(code);
    }
  }
  say(`blocked clearnet attempts: ${guard.blocked.length}`);
  process.exit(0);
} catch (e) {
  say(e.message);
  process.exit(worker && e.name === 'MixRouteError' ? EXIT_REBUILD : 1);
}
