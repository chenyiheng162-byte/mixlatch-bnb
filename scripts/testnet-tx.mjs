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
if (arg === 'new' && !existsSync(file)) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(file, generatePrivateKey(), { mode: 0o600, flag: 'wx' });
}
const account = privateKeyToAccount(readFileSync(file, 'utf8').trim());
if (arg === 'new') console.log(account.address);
else if (/^\d+$/.test(arg ?? '')) {
  // 0.1 gwei was the BSC testnet gas price when this was written; override with GAS_GWEI.
  const gasPrice = BigInt(Math.round(Number(process.env.GAS_GWEI ?? 0.1) * 1e9));
  console.log(await account.signTransaction({ type: 'legacy', chainId: 97, nonce: Number(arg), to: account.address, value: 0n, gas: 21_000n, gasPrice }));
} else {
  console.error('usage: testnet-tx.mjs new | <nonce>');
  process.exit(2);
}
