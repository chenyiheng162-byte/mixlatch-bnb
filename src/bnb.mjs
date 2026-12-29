// Read-only BNB Chain calls, batched through Multicall3 so that one mixnet
// round trip answers "what does this wallet hold".
import { decodeFunctionResult, encodeFunctionData, formatUnits, getAddress, parseAbi, parseTransaction, keccak256 } from 'viem';

export const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11';

export const CHAINS = {
  bsc: { id: 56, endpoints: ['https://bsc-dataseed.bnbchain.org', 'https://bsc-rpc.publicnode.com', 'https://bsc-dataseed1.defibit.io'],
    tokens: [['USDT', '0x55d398326f99059fF775485246999027B3197955', 18], ['USDC', '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d', 18]] },
  'bsc-testnet': { id: 97, endpoints: ['https://bsc-testnet-dataseed.bnbchain.org', 'https://bsc-testnet-rpc.publicnode.com'], tokens: [] },
  opbnb: { id: 204, endpoints: ['https://opbnb-mainnet-rpc.bnbchain.org', 'https://opbnb-rpc.publicnode.com'], tokens: [] },
};

const abi = parseAbi([
  'function aggregate3((address target, bool allowFailure, bytes callData)[] calls) view returns ((bool success, bytes returnData)[])',
  'function getEthBalance(address a) view returns (uint256)',
  'function getBlockNumber() view returns (uint256)',
  'function getChainId() view returns (uint256)',
  'function balanceOf(address a) view returns (uint256)',
]);

// An address as a person typed it. getAddress alone takes any mix of capitals, but mixed case is an
// EIP-55 checksum: if it does not match, a character was mistyped and another wallet would be read.
export function readAddress(input) {
  const text = String(input).trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(text)) throw new Error('an address starts with 0x followed by 40 hex digits');
  const who = getAddress(text);
  const hex = text.slice(2);
  if (hex !== hex.toLowerCase() && hex !== hex.toUpperCase() && text !== who) throw new Error('the capital letters do not match the address checksum');
  return who;
}

export async function walletStatus(rpc, chainName, address) {
  const chain = CHAINS[chainName];
  if (!chain) throw new Error(`unknown chain ${chainName}`);
  const who = getAddress(address);
  const mc = (functionName, args = []) => ({ target: MULTICALL3, allowFailure: false, callData: encodeFunctionData({ abi, functionName, args }) });
  const calls = [mc('getChainId'), mc('getBlockNumber'), mc('getEthBalance', [who]),
    ...chain.tokens.map(([, token]) => ({ target: token, allowFailure: false, callData: encodeFunctionData({ abi, functionName: 'balanceOf', args: [who] }) }))];
  const raw = await rpc.request({ method: 'eth_call', params: [{ to: MULTICALL3, data: encodeFunctionData({ abi, functionName: 'aggregate3', args: [calls] }) }, 'latest'] });
  const out = decodeFunctionResult({ abi, functionName: 'aggregate3', data: raw });
  const num = (i, functionName) => decodeFunctionResult({ abi, functionName, data: out[i].returnData });
  const chainId = Number(num(0, 'getChainId'));
  if (chainId !== chain.id) throw new Error(`endpoint is on chain ${chainId}, expected ${chain.id}`);
  return {
    chain: chainName, chainId, address: who, block: Number(num(1, 'getBlockNumber')),
    native: formatUnits(num(2, 'getEthBalance'), 18),
    tokens: Object.fromEntries(chain.tokens.map(([sym, , dec], i) => [sym, formatUnits(num(3 + i, 'balanceOf'), dec)])),
  };
}

// Relays a transaction that was signed elsewhere. Mixlatch never holds a key.
export async function broadcast(rpc, rawTx) {
  if (!/^0x([0-9a-fA-F]{2}){60,}$/.test(rawTx)) throw new Error('not a signed raw transaction');
  const expected = keccak256(rawTx);
  let hash;
  try {
    hash = await rpc.request({ method: 'eth_sendRawTransaction', params: [rawTx] });
  } catch (e) {
    // Over a slow mixnet the node can take the transaction and the reply can still be
    // lost, so the retry is answered with an error although the send worked.
    if (/already known|already imported/i.test(e.message)) return expected;
    if (/nonce too low/i.test(e.message) && await rpc.request({ method: 'eth_getTransactionReceipt', params: [expected] })) return expected;
    throw e;
  }
  if (hash.toLowerCase() !== expected) throw new Error(`node returned ${hash}, expected ${expected}`);
  return hash;
}

// The gate for transactions pasted into a web page: only one that is signed for BSC testnet
// gets through. The chain id is part of what was signed, so a node of another chain refuses it
// too; a legacy transaction without one could be replayed on any chain, so it is refused here.
export function checkTestnetTx(input) {
  const raw = String(input).trim();
  const refuse = (why) => { throw new Error(`${why}; nothing was sent`); };
  if (/^(0x)?[0-9a-fA-F]{64}$/.test(raw)) refuse('that is 32 bytes, the size of a private key or a hash: never paste a key, sign in your wallet');
  let tx;
  if (/^0x([0-9a-fA-F]{2}){60,}$/.test(raw)) { try { tx = parseTransaction(raw); } catch { /* refused below */ } }
  if (!tx) refuse('not a signed raw transaction');
  if (!tx.r || !tx.s) refuse('the transaction is not signed');
  if (tx.chainId === undefined) refuse('a legacy transaction without a chain id can be replayed on any chain');
  if (tx.chainId !== CHAINS['bsc-testnet'].id) refuse(`signed for chain ${tx.chainId}, only BSC testnet (97) is relayed here`);
  return { raw, hash: keccak256(raw), chainId: tx.chainId };
}

// Polls until the transaction is in a block. A failed round trip is not an answer, so keep asking,
// unless retrySilent is false: then the caller wants to go on through another tunnel. A rate limit
// (-32005) says nothing about the transaction either.
// pick takes more out of the node's receipt.
export async function waitForReceipt(rpc, hash, { timeoutMs = 180_000, pollMs = 3000, retrySilent = true, pick = () => ({}) } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await rpc.request({ method: 'eth_getTransactionReceipt', params: [hash] });
      if (r) return { hash, block: Number(r.blockNumber), success: r.status === '0x1', gasUsed: Number(r.gasUsed), ...pick(r) };
    } catch (e) {
      if (e.code !== -32005 && (e.name !== 'MixRouteError' || !retrySilent)) throw e;
    }
    await new Promise((res) => setTimeout(res, pollMs));
  }
  throw new Error(`no receipt for ${hash} after ${Math.round(timeoutMs / 1000)} s; it may still be mined`);
}
