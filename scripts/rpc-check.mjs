// An ordinary viem client, with nothing from this repo in it, pointed at `mixguard serve`.
//   node bin/mixguard.mjs serve bsc-testnet      (in another terminal)
//   node scripts/rpc-check.mjs [url]
import { createPublicClient, http } from 'viem';
import { bscTestnet } from 'viem/chains';

const client = createPublicClient({ chain: bscTestnet, transport: http(process.argv[2] ?? 'http://127.0.0.1:8545', { timeout: 300_000, retryCount: 0 }) });
// the relay recorded in docs/broadcast-run.txt
const hash = '0x7655da0fea3081d4deb0769a78097b72dcb74440730bd2edac1c0f6584affe0c';
const address = '0x000000000000000000000000000000000000dEaD';
const calls = {
  getChainId: () => client.getChainId(),
  getBlockNumber: () => client.getBlockNumber(),
  getBalance: () => client.getBalance({ address }),
  getTransactionCount: () => client.getTransactionCount({ address }),
  estimateGas: () => client.estimateGas({ account: address, to: address, value: 0n }),
  getGasPrice: () => client.getGasPrice(),
  estimateMaxPriorityFeePerGas: () => client.estimateMaxPriorityFeePerGas(),
  getFeeHistory: async () => (await client.getFeeHistory({ blockCount: 2, rewardPercentiles: [50] })).oldestBlock,
  getTransaction: async () => (await client.getTransaction({ hash })).blockNumber,
  getTransactionReceipt: async () => (await client.getTransactionReceipt({ hash })).status,
  getLogs: async () => `${(await client.getLogs()).length} logs`,
};
let failed = 0;
for (const [name, call] of Object.entries(calls)) {
  const s = performance.now();
  try { console.log(`${name}: ${await call()} (${Math.round(performance.now() - s)} ms)`); }
  catch (e) { failed++; console.log(`${name}: FAILED ${e.details ?? e.shortMessage ?? e.message}`); }
}
process.exit(failed ? 1 : 0);
