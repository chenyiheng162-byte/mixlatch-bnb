import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeFunctionData, encodeEventTopics, parseAbi, parseTransaction, recoverTransactionAddress } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { REGISTRY, agentUri, isSponsored, mintedAgent, signRegistration } from '../src/agent.mjs';

const account = privateKeyToAccount(generatePrivateKey()); // made up for this run, holds nothing
const uri = agentUri({ name: 'Ä & b', description: '100% "test"' });
const transfer = (from, to, id, address = REGISTRY) => ({ address, data: '0x', topics: encodeEventTopics({ abi: parseAbi(['event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)']), args: { from, to, tokenId: id } }) });
const ZERO = `0x${'0'.repeat(40)}`;
const OTHER = `0x${'1'.repeat(40)}`;

test('the registration is a testnet call to the registry that cannot cost its sender anything', async () => {
  const signed = await signRegistration({ account, uri });
  const tx = parseTransaction(signed.raw);
  assert.equal(tx.chainId, 97);
  assert.equal(tx.gasPrice ?? 0n, 0n);
  assert.equal(tx.value ?? 0n, 0n);
  assert.equal(tx.to.toLowerCase(), REGISTRY.toLowerCase());
  assert.equal(await recoverTransactionAddress({ serializedTransaction: signed.raw }), account.address);
  const { args } = decodeFunctionData({ abi: parseAbi(['function register(string)']), data: tx.data });
  // bnbagent-sdk reads only this kind of data URI and returns null for others
  const [prefix, body] = args[0].split(',');
  assert.equal(prefix, 'data:application/json;base64');
  assert.deepEqual(JSON.parse(Buffer.from(body, 'base64').toString('utf8')), { type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1', name: 'Ä & b', description: '100% "test"', image: '', services: [], registrations: [] });
});

test('the sponsor is asked about the call that was signed, and only a clear yes counts', async () => {
  const signed = await signRegistration({ account, uri });
  const asked = [];
  const says = (result) => ({ request: async (q) => { asked.push(q); return result; } });
  assert.equal(await isSponsored(says({ sponsorable: true }), signed), true);
  for (const no of [{ sponsorable: false }, {}, null, 'true']) assert.equal(await isSponsored(says(no), signed), false);
  const tx = parseTransaction(signed.raw);
  assert.deepEqual(asked[0], { method: 'pm_isSponsorable', params: [{ from: account.address, to: REGISTRY, value: '0x0', data: tx.data, gas: `0x${tx.gas.toString(16)}` }] });
});

test('only an identity newly made for this address by this registry counts', () => {
  const owner = account.address;
  assert.equal(mintedAgent({ logs: [{ address: REGISTRY, data: '0x', topics: [`0x${'ab'.repeat(32)}`] }, transfer(ZERO, owner, 42n)] }, owner), '42');
  for (const log of [transfer(ZERO, OTHER, 1n), transfer(OTHER, owner, 1n), transfer(ZERO, owner, 1n, OTHER)]) assert.equal(mintedAgent({ logs: [log] }, owner), undefined);
  assert.equal(mintedAgent({}, owner), undefined);
});

test('the receipt of a real sponsored registration is read correctly', () => {
  // Somebody else's agent, BSC testnet, gas price 0: 0xd62530887f8640f7244728e41adeaa5917d6dc53e4a928f37f9f9cd60d1b401b.
  // Its four logs in order; the data of the three registry events after the transfer is left out.
  const owner = '0xa1450178de46fd514f059df9f55f0f6390005241';
  const topic = `0x${owner.slice(2).padStart(64, '0')}`;
  const id = '0x0000000000000000000000000000000000000000000000000000000000000d72';
  const logs = [
    ['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', `0x${'0'.repeat(64)}`, topic, id],
    ['0xf8e1a15aba9398e019f0b49df1a4fde98ee17ae345cb5f6b5e2c27f5033e8ce7'],
    ['0xca52e62c367d81bb2e328eb795f7c7ba24afb478408a26c0e201d155c449bc4a', id, topic],
    ['0x2c149ed548c6d2993cd73efe187df6eccabe4538091b33adbd25fafdb8a1468b', id, '0x2ac6109326e720d1435c0db66f7e35eda7839f52b6f1f5520a60788e132b4e39'],
  ].map((topics) => ({ address: REGISTRY.toLowerCase(), topics, data: '0x' }));
  assert.equal(mintedAgent({ logs }, owner), '3442');
  assert.equal(mintedAgent({ logs }, account.address), undefined);
});
