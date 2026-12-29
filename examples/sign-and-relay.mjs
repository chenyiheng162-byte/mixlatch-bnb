// Sends test BNB on BSC testnet with every step after tunnel setup inside the mixnet:
// read nonce, gas price and balance, sign on this machine, relay, wait for the block.
//   node examples/sign-and-relay.mjs [--to <address>] [--value <tBNB>] [--dry-run]
// Defaults to 0 tBNB to yourself. --dry-run signs and stops before relaying.
// Create and fund the key first: node scripts/testnet-tx.mjs new
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { formatEther, keccak256, parseEther } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { CHAINS, armGuard, broadcast, createMixRpc, openMixnet, waitForReceipt } from '../src/index.mjs';
import { EXIT_REBUILD, inWorkers } from '../src/watch.mjs';
import { readAddress } from '../src/bnb.mjs';

const CHAIN = 'bsc-testnet';
const GAS = 21_000n; // a plain transfer; a contract that needs more makes it revert
const MAX_FEE = parseEther('0.0005'); // the RPC node names the gas price, so do not sign just any

// `account` is a viem local account. Only its address and the signed result reach `rpc`.
export async function signAndRelay({ rpc, account, to = account.address, value = 0n, dryRun = false, say = () => {}, receipt = {} }) {
  const read = (method, ...params) => rpc.request({ method, params }).then(BigInt);
  const [chainId, nonce, gasPrice, balance] = await Promise.all([
    read('eth_chainId'), read('eth_getTransactionCount', account.address, 'pending'),
    read('eth_gasPrice'), read('eth_getBalance', account.address, 'latest'),
  ]);
  const expected = CHAINS[CHAIN].id;
  if (chainId !== BigInt(expected)) throw new Error(`endpoint is on chain ${chainId}, expected ${expected}; nothing signed`);
  const fee = GAS * gasPrice;
  if (fee > MAX_FEE) throw new Error(`fee ${formatEther(fee)} tBNB is over the ${formatEther(MAX_FEE)} limit; nothing signed`);
  if (balance < value + fee) throw new Error(`balance ${formatEther(balance)} tBNB does not cover ${formatEther(value + fee)}; nothing signed`);

  const raw = await account.signTransaction({ type: 'legacy', chainId: expected, nonce: Number(nonce), to, value, gas: GAS, gasPrice });
  const hash = keccak256(raw);
  say(`signed locally: ${hash}, nonce ${nonce}`);
  if (dryRun) return { hash, raw, relayed: false };
  try {
    await broadcast(rpc, raw);
  } catch (e) {
    // An earlier attempt may have reached a node although its reply was lost, whatever the
    // last answer says. Running this again could sign a second transaction; relaying the
    // same bytes again cannot pay twice.
    throw new Error(`relay of ${hash} not confirmed (${e.message}); it may still have been sent. Relay the same transaction again:\n  node bin/mixlatch.mjs broadcast ${CHAIN} ${raw}`);
  }
  say('accepted by the node, waiting for a block');
  return { ...await waitForReceipt(rpc, hash, receipt), relayed: true };
}

async function main() {
  const { values } = parseArgs({ options: { to: { type: 'string' }, value: { type: 'string', default: '0' }, 'dry-run': { type: 'boolean', default: false } } });
  if (!/^\d+(\.\d{1,18})?$/.test(values.value)) throw new Error('--value takes an amount in tBNB, such as 0.0001');
  // money goes there, so a checksum that does not match is a typo, not a style of writing
  // an empty value (an unset variable) must not pass: it signs a transaction with no recipient
  const to = values.to === undefined ? undefined : readAddress(values.to);
  const keyFile = process.env.MIXLATCH_KEY_FILE ?? join(homedir(), '.config', 'mixlatch-testnet', 'key');
  let account;
  // not passing the original error on: it could quote the file's contents
  try { account = privateKeyToAccount(readFileSync(keyFile, 'utf8').trim()); }
  catch { throw new Error('no usable testnet key; create one with: node scripts/testnet-tx.mjs new'); }

  const say = (s) => console.error(`[sign-and-relay] ${s}`);
  say('opening mixnet tunnel');
  const net = await openMixnet().catch((e) => { throw Object.assign(new Error(`tunnel failed: ${e?.message ?? e}`), { name: 'MixRouteError' }); });
  const guard = armGuard();
  say('tunnel up, clearnet guard armed');
  const rpc = createMixRpc({
    endpoints: CHAINS[CHAIN].endpoints, fetch: net.fetch, attempts: 2,
    onAttempt: (a) => say(`${a.method} via mixnet ${new URL(a.url).host}: ${a.ok ? 'ok' : a.error} (${a.ms} ms)`),
  });
  try {
    const result = await signAndRelay({ rpc, account, to, value: parseEther(values.value), dryRun: values['dry-run'], say });
    console.log(JSON.stringify({ chain: CHAIN, ...result }));
    if (result.relayed && !result.success) throw new Error('transaction reverted');
  } finally {
    say(`blocked clearnet attempts: ${guard.blocked.length}`);
  }
}

// A MixRouteError can only come from opening the tunnel or from the reads before signing
// (a failed relay is reported as a plain Error and a failed receipt poll is retried), so
// starting over in a new process, with a new tunnel, cannot send twice. A worker that crashed
// may have relayed already, and a second run would sign a new nonce, so that is not restarted.
async function run() {
  if (!process.env.MIXLATCH_WORKER) {
    return inWorkers(fileURLToPath(import.meta.url), {
      maxRuns: Number(process.env.MIXLATCH_TUNNELS) || 3,
      onCrash: (signal) => { console.error(`[sign-and-relay] stopped by ${signal}. If a "signed locally" line is above, look that hash up before running this again: it may have been sent.`); return 1; },
      onRestart: (ms) => console.error(`[sign-and-relay] rebuilding the tunnel in ${ms / 1000} s; nothing was signed or sent`),
    });
  }
  try { await main(); return 0; }
  catch (e) {
    console.error(`[sign-and-relay] ${e?.message ?? e}`);
    return e?.name === 'MixRouteError' ? EXIT_REBUILD : 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(await run());
