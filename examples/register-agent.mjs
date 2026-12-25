// Gives an AI agent its on-chain identity (ERC-8004, BSC testnet) without showing anyone its IP address:
// asks the MegaFuel sponsor to pay the gas, signs on this machine, sends and waits, all through the mixnet.
//   node examples/register-agent.mjs --name "My agent" --description "What it does" [--dry-run]
// Uses the key in MIXLATCH_KEY_FILE, or a throwaway one that is gone afterwards. No test coins needed.
// --dry-run stops after the sponsor's answer: it signs, but sends nothing.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { CHAINS, SPONSOR, agentUri, armGuard, broadcast, createMixRpc, isSponsored, mintedAgent, openMixnet, signRegistration, waitForReceipt } from '../src/index.mjs';
import { EXIT_REBUILD, inWorkers } from '../src/watch.mjs';

const say = (s) => console.error(`[register-agent] ${s}`);

async function main() {
  const { values } = parseArgs({ options: { name: { type: 'string', default: 'Mixlatch example agent' }, description: { type: 'string', default: 'Throwaway test identity from the Mixlatch example, registered over the Nym mixnet.' }, 'dry-run': { type: 'boolean', default: false } } });
  const file = process.env.MIXLATCH_KEY_FILE;
  let account;
  // not passing the original error on: it could quote the file's contents
  try { account = privateKeyToAccount(file ? readFileSync(file, 'utf8').trim() : generatePrivateKey()); }
  catch { throw new Error('MIXLATCH_KEY_FILE does not hold a usable key'); }

  say('opening mixnet tunnel');
  const net = await openMixnet().catch((e) => { throw Object.assign(new Error(`tunnel failed: ${e?.message ?? e}`), { name: 'MixRouteError' }); });
  const guard = armGuard();
  say('tunnel up, clearnet guard armed');
  const rpcTo = (endpoints) => createMixRpc({ endpoints, fetch: net.fetch, attempts: 2, onAttempt: (a) => say(`${a.method} via mixnet ${new URL(a.url).host}: ${a.ok ? 'ok' : a.error} (${a.ms} ms)`) });
  const node = rpcTo(CHAINS['bsc-testnet'].endpoints);
  const sponsor = rpcTo([SPONSOR]);
  try {
    const nonce = file ? Number(await node.request({ method: 'eth_getTransactionCount', params: [account.address, 'pending'] })) : 0;
    const tx = await signRegistration({ account, uri: agentUri(values), nonce });
    say(`signed locally: ${tx.hash}, from ${tx.from}, nonce ${nonce}`);
    if (!await isSponsored(sponsor, tx)) throw new Error('the sponsor does not pay for registrations at the moment; nothing was sent');
    if (values['dry-run']) return console.log(JSON.stringify({ sponsored: true, sent: false, hash: tx.hash, from: tx.from }));
    try { await broadcast(sponsor, tx.raw); }
    catch (e) {
      // not a MixRouteError on purpose: a new process would sign a second registration
      say(`no clear answer to the send (${e.message}); looking for ${tx.hash} on chain`);
    }
    const r = await waitForReceipt(node, tx.hash, { pick: (receipt) => ({ agentId: mintedAgent(receipt, tx.from) }) });
    console.log(JSON.stringify({ sponsored: true, sent: true, from: tx.from, ...r }));
    if (!r.success || r.agentId === undefined) throw new Error('mined, but no agent was registered');
  } finally {
    say(`blocked clearnet attempts: ${guard.blocked.length}`);
  }
}

// As in sign-and-relay.mjs: a MixRouteError can only come from before the send, so only that starts over.
if (!process.env.MIXLATCH_WORKER) {
  process.exit(await inWorkers(fileURLToPath(import.meta.url), {
    maxRuns: Number(process.env.MIXLATCH_TUNNELS) || 3,
    onCrash: (signal) => { say(`stopped by ${signal}. If a "signed locally" line is above, look that hash up before running this again.`); return 1; },
    onRestart: (ms) => say(`rebuilding the tunnel in ${ms / 1000} s; nothing was sent`),
  }));
}
try { await main(); process.exit(0); }
catch (e) { say(e?.message ?? e); process.exit(e?.name === 'MixRouteError' ? EXIT_REBUILD : 1); }
