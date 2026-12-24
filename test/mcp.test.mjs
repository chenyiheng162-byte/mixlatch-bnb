import test from 'node:test';
import assert from 'node:assert/strict';
import { createPublicClient, http } from 'viem';
import { bsc } from 'viem/chains';
import { createRpcFetch } from '../src/mcp.mjs';

const post = (body) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const reply = (seen) => async (url, init) => {
  const { id, method } = JSON.parse(init.body);
  seen.push([new URL(url).hostname, method]);
  return Response.json({ jsonrpc: '2.0', id, result: '0x10' });
};

test('an RPC address the program hard-codes is answered through the given fetch, with the caller\'s id', async () => {
  const seen = [];
  const f = createRpcFetch({ fetch: reply(seen) });
  const one = await (await f('https://bsc-dataseed.binance.org', post({ jsonrpc: '2.0', id: 7, method: 'eth_blockNumber' }))).json();
  assert.deepEqual(one, { jsonrpc: '2.0', id: 7, result: '0x10' });
  await f('https://data-seed-prebsc-1-s1.binance.org:8545', post({ jsonrpc: '2.0', id: 1, method: 'eth_chainId' }));
  assert.equal(seen.length, 2);
  assert.notEqual(seen[0][0], seen[1][0], 'mainnet and testnet go to different nodes');
});

test('a batch is answered in order', async () => {
  const f = createRpcFetch({ fetch: reply([]) });
  const out = await (await f('https://bsc-dataseed.binance.org', post([{ id: 1, method: 'eth_chainId' }, { id: 2, method: 'eth_blockNumber' }]))).json();
  assert.deepEqual(out.map((x) => x.id), [1, 2]);
});

test('any other address, another method and a look-alike host are refused without a request', async () => {
  const seen = [];
  const f = createRpcFetch({ fetch: reply(seen) });
  for (const url of ['https://eth.llamarpc.com', 'https://api.example.com/x', 'https://bsc-dataseed.binance.org.example.com', 'https://constructor/']) {
    await assert.rejects(f(url, post({ id: 1, method: 'eth_chainId' })), /refused/);
  }
  await assert.rejects(f('https://bsc-dataseed.binance.org'), /refused GET/);
  assert.equal(seen.length, 0);
});

test('with the tunnel gone the caller gets an error and nothing falls back to the real fetch', async (t) => {
  const real = t.mock.method(globalThis, 'fetch', async () => { throw new Error('clearnet used'); });
  const f = createRpcFetch({ fetch: async () => { throw new Error('tunnel closed'); } });
  const out = await (await f('https://bsc-dataseed.binance.org', post({ id: 3, method: 'eth_chainId' }))).json();
  assert.match(out.error.message, /nothing was sent in clear/);
  assert.equal(real.mock.callCount(), 0);
});

test('a key-holding method is refused, and a node error keeps its code and data', async () => {
  const f = createRpcFetch({ fetch: async (u, init) => Response.json({ jsonrpc: '2.0', id: JSON.parse(init.body).id, error: { code: 3, message: 'execution reverted', data: '0x08' } }) });
  const ask = async (method) => (await (await f('https://bsc-dataseed.binance.org', post({ id: 1, method }))).json()).error;
  assert.equal((await ask('eth_sign')).code, -32601);
  assert.deepEqual(await ask('eth_call'), { code: 3, message: 'execution reverted', data: '0x08' });
});

test('viem gives up on a slow answer and asks again: it gets that answer, from one mixnet request', async (t) => {
  const seen = [];
  const slow = createRpcFetch({ fetch: async (u, init) => { await new Promise((r) => setTimeout(r, 400)); return reply(seen)(u, init); } });
  t.mock.method(globalThis, 'fetch', slow);
  const client = createPublicClient({ chain: bsc, transport: http('https://bsc-dataseed.binance.org', { timeout: 150, retryDelay: 10 }), cacheTime: 0 });
  assert.equal(await client.getBlockNumber(), 16n);
  assert.equal(seen.length, 1);
  await client.getBlockNumber();
  assert.equal(seen.length, 2, 'a later question is asked afresh, not answered from memory');
});

test('an answer that arrives between two tries is handed to the next one, once', async () => {
  const seen = [];
  const f = createRpcFetch({ fetch: async (u, init) => { await new Promise((r) => setTimeout(r, 30)); return reply(seen)(u, init); } });
  const ask = (id, signal) => f('https://bsc-dataseed.binance.org', { ...post({ id, method: 'eth_blockNumber' }), signal }).then((r) => r.json());
  const gaveUp = new AbortController();
  const first = ask(1, gaveUp.signal);
  await new Promise((r) => setTimeout(r, 5));
  gaveUp.abort();
  await first;
  assert.deepEqual(await ask(2), { jsonrpc: '2.0', id: 2, result: '0x10' });
  assert.equal(seen.length, 1);
  await ask(3);
  assert.equal(seen.length, 2);
});

test('two callers that both still wait each get their own request', async () => {
  const seen = [];
  const f = createRpcFetch({ fetch: reply(seen) });
  await Promise.all([1, 2].map((id) => f('https://bsc-dataseed.binance.org', post({ id, method: 'eth_blockNumber' }))));
  assert.equal(seen.length, 2);
});
