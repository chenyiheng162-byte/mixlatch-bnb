// Sends test BNB on BSC testnet with every step after tunnel setup inside the mixnet:
// read nonce, gas price and balance, sign on this machine, relay, wait for the block.
//   node examples/sign-and-relay.mjs [--to <address>] [--value <tBNB>] [--dry-run]
// Defaults to 0 tBNB to yourself. --dry-run signs and stops before relaying.
// Create and fund the key first: node scripts/testnet-tx.mjs new
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { formatEther, getAddress, keccak256, parseEther } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { CHAINS, armGuard, broadcast, createMixRpc, openMixnet, waitForReceipt } from '../src/index.mjs';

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
  const to = values.to && getAddress(values.to);
  const keyFile = process.env.MIXLATCH_KEY_FILE ?? join(homedir(), '.config', 'mixlatch-testnet', 'key');
  let account;
  // not passing the original error on: it could quote the file's contents
  try { account = privateKeyToAccount(readFileSync(keyFile, 'utf8').trim()); }
  catch { throw new Error('no usable testnet key; create one with: node scripts/testnet-tx.mjs new'); }

  const say = (s) => console.error(`[sign-and-relay] ${s}`);
  say('opening mixnet tunnel');
  const net = await openMixnet();
  const guard = armGuard();
  say('tunnel up, clearnet guard armed');
  const rpc = createMixRpc({
    endpoints: CHAINS[CHAIN].endpoints, fetch: net.fetch,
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(() => process.exit(0), (e) => { console.error(`[sign-and-relay] ${e?.message ?? e}`); process.exit(1); });
}
