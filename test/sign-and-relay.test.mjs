// Offline: a simulated node behind the real transport. No tunnel, no testnet, a key made per run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { keccak256, parseEther, parseTransaction, recoverTransactionAddress } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { createMixRpc } from '../src/transport.mjs';
import { signAndRelay } from '../examples/sign-and-relay.mjs';

const key = generatePrivateKey();
const account = privateKeyToAccount(key);
const hex = (n) => `0x${n.toString(16)}`;

function node({ chainId = 97, gasPrice = 100_000_000n, balance = parseEther('0.01'), loseReplies = false, thenError } = {}) {
  const bodies = [];
  const relayed = [];
  let polls = 0;
  const answers = {
    eth_chainId: () => hex(chainId),
    eth_getTransactionCount: () => hex(7),
    eth_gasPrice: () => hex(gasPrice),
    eth_getBalance: () => hex(balance),
    eth_sendRawTransaction: ([raw]) => {
      relayed.push(raw);
      if (loseReplies && !(thenError && relayed.length > 1)) throw new Error('timeout');
      if (thenError) throw Object.assign(new Error(thenError), { rpc: true });
      return keccak256(raw);
    },
    eth_getTransactionReceipt: () => (thenError || ++polls < 2 ? null : { blockNumber: '0x10', status: '0x1', gasUsed: '0x5208' }),
  };
  const rpc = createMixRpc({
    endpoints: ['https://a.example', 'https://b.example'],
    fetch: async (url, { body }) => {
      bodies.push(body);
      const { method, params } = JSON.parse(body);
      let result;
      try { result = answers[method](params); } catch (e) {
        if (!e.rpc) throw e;
        return { ok: true, json: async () => ({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: e.message } }) };
      }
      return { ok: true, json: async () => ({ jsonrpc: '2.0', id: 1, result }) };
    },
  });
  return { rpc, bodies, relayed };
}

test('signs locally from what the node reports, relays once and waits for the block', async () => {
  const n = node();
  const to = '0x000000000000000000000000000000000000dEaD';
  const r = await signAndRelay({ rpc: n.rpc, account, to, value: 5n, receipt: { pollMs: 1 } });
  assert.equal(n.relayed.length, 1);
  const [raw] = n.relayed;
  const { chainId, nonce, gas, gasPrice, value, to: sentTo } = parseTransaction(raw);
  assert.deepEqual({ chainId, nonce, gas, gasPrice, value, to: sentTo.toLowerCase() }, { chainId: 97, nonce: 7, gas: 21_000n, gasPrice: 100_000_000n, value: 5n, to: to.toLowerCase() });
  assert.equal(await recoverTransactionAddress({ serializedTransaction: raw }), account.address);
  assert.deepEqual(r, { hash: keccak256(raw), block: 16, success: true, gasUsed: 21000, relayed: true });
  assert.ok(!n.bodies.join().toLowerCase().includes(key.slice(2)), 'the key must not be in any request');
});

test('signs nothing for another chain, an outsized fee or a short balance', async () => {
  let signed = 0;
  const watched = { ...account, signTransaction: (...a) => { signed++; return account.signTransaction(...a); } };
  for (const [state, message] of [[{ chainId: 56 }, /chain 56, expected 97/], [{ gasPrice: 10n ** 12n }, /over the/], [{ balance: 0n }, /does not cover/]]) {
    const n = node(state);
    await assert.rejects(signAndRelay({ rpc: n.rpc, account: watched }), message);
    assert.equal(n.relayed.length, 0);
  }
  assert.equal(signed, 0);
});

test('dry run signs a transfer to yourself and relays nothing', async () => {
  const n = node();
  const r = await signAndRelay({ rpc: n.rpc, account, dryRun: true });
  assert.equal(parseTransaction(r.raw).to.toLowerCase(), account.address.toLowerCase());
  assert.equal(r.relayed, false);
  assert.equal(n.relayed.length, 0);
});

test('when the relay is not confirmed, only one transaction exists and the error says how to relay it again', async () => {
  // every reply lost; or one lost, then a node that has the nonce but not yet the receipt
  for (const state of [{ loseReplies: true }, { loseReplies: true, thenError: 'nonce too low' }]) {
    const n = node(state);
    let error;
    await signAndRelay({ rpc: n.rpc, account }).catch((e) => { error = e; });
    assert.ok(n.relayed.length > 1);
    assert.equal(new Set(n.relayed).size, 1);
    assert.match(error.message, /may still have been sent/);
    assert.ok(error.message.includes(n.relayed[0]));
  }
});

test('command line: a bad amount or key stops before the tunnel, without quoting the key file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mixlatch-'));
  try {
    const file = join(dir, 'key');
    writeFileSync(file, 'not-a-key-but-secret');
    const run = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('../examples/sign-and-relay.mjs', import.meta.url)), ...args], { env: { ...process.env, MIXLATCH_KEY_FILE: file }, encoding: 'utf8', timeout: 20_000 });
    for (const [args, message] of [[['--value', '1e3'], /takes an amount/], [['--to', '', '--value', '0.0001'], /an address starts with 0x/], [[], /no usable testnet key/]]) {
      const r = run(...args);
      assert.equal(r.status, 1);
      assert.match(r.stderr, message);
      assert.doesNotMatch(r.stderr, /opening mixnet|but-secret/);
    }
  } finally { rmSync(dir, { recursive: true }); }
});
