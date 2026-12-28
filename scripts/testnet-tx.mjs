// Signs a BSC testnet (chain 97) transfer of 0 to itself with a throwaway key, offline.
//   node scripts/testnet-tx.mjs new        creates the key file if missing, prints the address
//   node scripts/testnet-tx.mjs <nonce>    prints the signed raw transaction
// The key lives outside the repository and is never printed. Use only faucet-sized test funds.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

const dir = join(homedir(), '.config', 'mixlatch-testnet');
const file = join(dir, 'key');
const arg = process.argv[2];
const stop = (message) => { console.error(message); process.exit(2); };
if (arg !== 'new' && !/^\d+$/.test(arg ?? '')) stop('usage: testnet-tx.mjs new | <nonce>');
if (arg === 'new' && !existsSync(file)) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(file, generatePrivateKey(), { mode: 0o600, flag: 'wx' });
}
// not passing the original error on: it could quote the file's contents
let account;
try { account = privateKeyToAccount(readFileSync(file, 'utf8').trim()); }
catch { stop('no usable testnet key; create one with: node scripts/testnet-tx.mjs new (it does not overwrite an existing key file)'); }
if (arg === 'new') console.log(account.address);
else {
  // 0.1 gwei was the BSC testnet gas price when this was written; override with GAS_GWEI.
  const gwei = Number(process.env.GAS_GWEI || 0.1);
  if (!(gwei > 0 && gwei <= 1000)) stop('GAS_GWEI is a gas price in gwei, for example 0.1');
  const gasPrice = BigInt(Math.round(gwei * 1e9));
  console.log(await account.signTransaction({ type: 'legacy', chainId: 97, nonce: Number(arg), to: account.address, value: 0n, gas: 21_000n, gasPrice }));
}
