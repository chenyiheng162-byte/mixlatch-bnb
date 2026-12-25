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
  assert.deepEqual(JSON.parse(decodeURIComponent(args[0].replace('data:application/json,', ''))), { type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1', name: 'Ä & b', description: '100% "test"' });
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
