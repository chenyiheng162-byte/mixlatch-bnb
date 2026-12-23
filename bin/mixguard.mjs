#!/usr/bin/env node
import { openMixnet } from '../src/mixnet.mjs';
import { armGuard } from '../src/guard.mjs';
import { createMixRpc } from '../src/transport.mjs';
import { CHAINS, walletStatus, broadcast, waitForReceipt } from '../src/bnb.mjs';

const [cmd, chain = 'bsc-testnet', arg] = process.argv.slice(2);
if (!['status', 'watch', 'broadcast'].includes(cmd) || !CHAINS[chain] || !arg) {
  console.error('usage: mixguard status|watch <bsc|bsc-testnet|opbnb> <address>\n       mixguard broadcast <chain> <signed raw tx>');
  process.exit(2);
}

const say = (s) => console.error(`[mixguard] ${s}`);
say('opening mixnet tunnel');
const net = await openMixnet();
const guard = armGuard();
say('tunnel up, clearnet guard armed');
const rpc = createMixRpc({
  endpoints: CHAINS[chain].endpoints, fetch: net.fetch,
  onAttempt: (a) => say(`${a.method} via mixnet ${new URL(a.url).host}: ${a.ok ? 'ok' : a.error} (${a.ms} ms)`),
});

try {
  if (cmd === 'broadcast') {
    const started = Date.now();
    const hash = await broadcast(rpc, arg);
    const sendMs = Date.now() - started;
    say(`accepted ${hash} after ${sendMs} ms, waiting for a block`);
    const receipt = await waitForReceipt(rpc, hash);
    console.log(JSON.stringify({ chain, ...receipt, sendMs, confirmedMs: Date.now() - started }));
    if (!receipt.success) throw new Error('transaction reverted');
  } else {
    let last;
    do {
      const s = await walletStatus(rpc, chain, arg);
      const holdings = JSON.stringify([s.native, s.tokens]);
      if (holdings !== last) console.log(JSON.stringify(s));
      last = holdings;
      // jittered so the polling rhythm is less of a signature
      if (cmd === 'watch') await new Promise((r) => setTimeout(r, 30_000 + Math.random() * 30_000));
    } while (cmd === 'watch');
  }
  say(`blocked clearnet attempts: ${guard.blocked.length}`);
  process.exit(0);
} catch (e) {
  say(e.message);
  process.exit(1);
}
