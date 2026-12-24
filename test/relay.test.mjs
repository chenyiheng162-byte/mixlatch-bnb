import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { keccak256, serializeTransaction } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { checkTestnetTx } from '../src/bnb.mjs';

const account = privateKeyToAccount(generatePrivateKey()); // made up for this run, holds nothing
const base = { nonce: 0, to: account.address, value: 0n, gas: 21_000n };
const legacy = (chainId) => account.signTransaction({ ...base, type: 'legacy', gasPrice: 1n, ...(chainId && { chainId }) });
const typed = (type, chainId) => account.signTransaction({ ...base, type, chainId, ...(type === 'eip1559' ? { maxFeePerGas: 1n } : { gasPrice: 1n }) });

test('a signed BSC testnet transaction passes, in every common type', async () => {
  for (const raw of [await legacy(97), await typed('eip1559', 97), await typed('eip2930', 97)]) {
    assert.deepEqual(checkTestnetTx(`  ${raw}\n`), { raw, hash: keccak256(raw), chainId: 97 });
  }
});

test('mainnet and other chains are refused', async () => {
  for (const raw of [await legacy(56), await typed('eip1559', 56), await typed('eip2930', 56)]) {
    assert.throws(() => checkTestnetTx(raw), /signed for chain 56.*nothing was sent/);
  }
  assert.throws(() => checkTestnetTx(serializeTransaction({ ...base, type: 'eip1559', chainId: 1, maxFeePerGas: 1n }, { r: '0x1', s: '0x1', yParity: 0 })), /nothing was sent/);
  const opbnb = await legacy(204);
  assert.throws(() => checkTestnetTx(opbnb), /chain 204/);
});

test('a legacy transaction without a chain id is refused', async () => {
  const raw = await legacy();
  assert.throws(() => checkTestnetTx(raw), /without a chain id.*nothing was sent/);
});

test('unsigned transactions, keys and junk are refused', () => {
  const unsigned = serializeTransaction({ ...base, type: 'legacy', chainId: 97, gasPrice: 1n, data: `0x${'ab'.repeat(80)}` });
  assert.throws(() => checkTestnetTx(unsigned), /the transaction is not signed/);
  assert.throws(() => checkTestnetTx(generatePrivateKey()), /never paste a key/);
  for (const junk of ['', 'hello', '0x', `0x${'00'.repeat(80)}`, `0x02${'ff'.repeat(80)}`]) assert.throws(() => checkTestnetTx(junk), /nothing was sent/);
});

test('the web page checks a pasted transaction before it opens a tunnel or sends', () => {
  const app = readFileSync(new URL('../web/app.mjs', import.meta.url), 'utf8');
  const handler = app.slice(app.indexOf("$('send').onclick"), app.indexOf("$('leak').onclick"));
  const at = (what) => { const i = handler.indexOf(what); assert.ok(i >= 0, what); return i; };
  assert.ok(at('checkTestnetTx(') < at('openTunnel()'));
  assert.ok(at('openTunnel()') < at('broadcast(rpc'));
  assert.ok(!handler.includes("$('chain')"), 'the network menu must not move the relay off testnet');
});
