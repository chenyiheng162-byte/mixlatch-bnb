import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import dns from 'node:dns';
import { createMixRpc, MixRouteError } from '../src/transport.mjs';
import { armGuard } from '../src/guard.mjs';
import { walletStatus, broadcast, waitForReceipt } from '../src/bnb.mjs';
import { encodeAbiParameters, parseAbiParameters, keccak256 } from 'viem';

// named imports are live bindings: they must see the guard too
import { lookup, resolve4 } from 'node:dns';
import { spawn, execSync } from 'node:child_process';
import { Worker } from 'node:worker_threads';

const A = 'https://a.example/rpc', B = 'https://b.example/rpc';
const reply = (result) => ({ ok: true, json: async () => ({ jsonrpc: '2.0', id: 1, result }) });

test('refuses to be built without an explicit fetch or with http', () => {
  assert.throws(() => createMixRpc({ endpoints: [A] }), /explicitly/);
  assert.throws(() => createMixRpc({ endpoints: ['http://a.example'], fetch: async () => {} }), /not https/);
});

test('fails over to another endpoint through the same fetch', async () => {
  const seen = [];
  const rpc = createMixRpc({ endpoints: [A, B], fetch: async (u) => { seen.push(u); if (u === A) throw new Error('timed out'); return reply('0x10'); } });
  assert.equal(await rpc.request({ method: 'eth_blockNumber' }), '0x10');
  assert.deepEqual(seen, [A, B]);
});

test('requests running side by side all leave a dead endpoint after one failure each', async () => {
  const seen = [];
  const rpc = createMixRpc({ endpoints: [A, B], fetch: async (u) => { seen.push(u); if (u === A) throw new Error('timed out'); return reply('0x10'); } });
  await Promise.all([1, 2, 3, 4].map(() => rpc.request({ method: 'eth_blockNumber' })));
  assert.deepEqual(seen, [A, A, A, A, B, B, B, B]);
});

test('fails closed: global fetch is never used when the mixnet is down', async () => {
  const real = globalThis.fetch;
  let clear = 0;
  globalThis.fetch = async () => { clear++; return reply('0x1'); };
  try {
    const rpc = createMixRpc({ endpoints: [A, B], attempts: 3, fetch: async () => { throw new Error('tunnel down'); } });
    await assert.rejects(rpc.request({ method: 'eth_blockNumber' }), (e) => e instanceof MixRouteError && e.attempts.length === 3);
    assert.equal(clear, 0);
  } finally { globalThis.fetch = real; }
});

test('times out a hung request', async () => {
  const rpc = createMixRpc({ endpoints: [A], attempts: 2, timeoutMs: 20, fetch: () => new Promise(() => {}) });
  await assert.rejects(rpc.request({ method: 'eth_blockNumber' }), MixRouteError);
});

test('a node error is returned, not retried; unknown methods are refused', async () => {
  let n = 0;
  const rpc = createMixRpc({ endpoints: [A, B], fetch: async () => { n++; return { ok: true, json: async () => ({ error: { code: -32000, message: 'nonce too low' } }) }; } });
  await assert.rejects(rpc.request({ method: 'eth_sendRawTransaction', params: ['0x00'] }), /nonce too low/);
  assert.equal(n, 1);
  await assert.rejects(rpc.request({ method: 'personal_sign' }), /not allowed/);
});

test('guard blocks fetch, raw sockets and DNS, then restores them', async () => {
  const g = armGuard();
  try {
    await assert.rejects(fetch('https://bsc-dataseed.bnbchain.org'));
    await assert.rejects(fetch('http://93.184.216.34/'));
    await new Promise((res) => { const s = net.connect(443, '1.1.1.1'); s.on('error', (e) => { assert.equal(e.code, 'EMIXLATCH'); res(); }); });
    await new Promise((res) => dns.lookup('example.com', (e) => { assert.equal(e.code, 'EMIXLATCH'); res(); }));
    await assert.rejects(dns.promises.lookup('evilnymtech.net'), /blocked/);
    assert.ok(g.blocked.length >= 5);
  } finally { g.disarm(); }
  const server = net.createServer((c) => c.end()).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  await new Promise((res, rej) => net.connect(server.address().port, '127.0.0.1').on('error', rej).on('close', res).resume());
  server.close();
});

test('guard covers named imports, child processes, workers and addons, then restores them', async () => {
  const g = armGuard();
  try {
    await new Promise((res) => lookup('example.com', (e) => { assert.equal(e.code, 'EMIXLATCH'); res(); }));
    await new Promise((res) => resolve4('example.com', (e) => { assert.equal(e.code, 'EMIXLATCH'); res(); }));
    await assert.rejects(dns.promises.resolveTxt('example.com'), { code: 'EMIXLATCH' });
    for (const start of [() => spawn('true'), () => execSync('true'), () => new Worker('', { eval: true }), () => process.dlopen({ exports: {} }, 'x.node'), ...(process.execve ? [() => process.execve('/usr/bin/true')] : [])]) {
      assert.throws(start, { code: 'EMIXLATCH' });
    }
    assert.deepEqual([...new Set(g.blocked.map((b) => b.kind))], ['dns', 'child process', 'worker thread', 'native addon']);
  } finally { g.disarm(); }
  assert.equal(String(execSync('echo restored')).trim(), 'restored');
  await new Worker('', { eval: true }).terminate();
});

const word = (v) => encodeAbiParameters(parseAbiParameters('uint256'), [v]);
const agg = (vals) => encodeAbiParameters(parseAbiParameters('(bool,bytes)[]'), [vals.map((v) => [true, word(v)])]);
const who = '0x000000000000000000000000000000000000dEaD';

test('walletStatus decodes one Multicall3 reply and checks the chain id', async () => {
  const s = await walletStatus({ request: async () => agg([97n, 1234n, 1500000000000000000n]) }, 'bsc-testnet', who);
  assert.deepEqual([s.block, s.native, s.chainId], [1234, '1.5', 97]);
  await assert.rejects(walletStatus({ request: async () => agg([56n, 1n, 0n]) }, 'bsc-testnet', who), /expected 97/);
});

test('broadcast checks the input and the returned hash', async () => {
  const raw = '0x' + 'ab'.repeat(100);
  assert.equal(await broadcast({ request: async () => keccak256(raw) }, raw), keccak256(raw));
  await assert.rejects(broadcast({ request: async () => '0x' + '00'.repeat(32) }, raw), /expected/);
  await assert.rejects(broadcast({ request: async () => '' }, '0x12'), /not a signed/);
});

test('broadcast survives a lost reply: the node already has the transaction', async () => {
  const raw = '0x' + 'ab'.repeat(100);
  const failing = (message, receipt) => ({ request: async ({ method }) => {
    if (method === 'eth_getTransactionReceipt') return receipt;
    throw new Error(message);
  } });
  assert.equal(await broadcast(failing('already known'), raw), keccak256(raw));
  assert.equal(await broadcast(failing('nonce too low', { status: '0x1' }), raw), keccak256(raw));
  await assert.rejects(broadcast(failing('nonce too low', null), raw), /nonce too low/);
  await assert.rejects(broadcast(failing('insufficient funds'), raw), /insufficient/);
});

test('waitForReceipt keeps polling through pending and failed round trips', async () => {
  const replies = [null, new MixRouteError('down', []), { blockNumber: '0x10', status: '0x1', gasUsed: '0x5208' }];
  const rpc = { request: async () => { const r = replies.shift(); if (r instanceof Error) throw r; return r; } };
  assert.deepEqual(await waitForReceipt(rpc, '0xaa', { pollMs: 1 }), { hash: '0xaa', block: 16, success: true, gasUsed: 21000 });
  await assert.rejects(waitForReceipt({ request: async () => null }, '0xaa', { pollMs: 1, timeoutMs: 20 }), /no receipt/);
});

test('waitForReceipt keeps polling when the nodes rate-limit, but not on another node error', async () => {
  const limit = Object.assign(new Error('limit exceeded'), { code: -32005 });
  const replies = [limit, { blockNumber: '0x10', status: '0x1', gasUsed: '0x5208' }];
  const rpc = { request: async () => { const r = replies.shift(); if (r instanceof Error) throw r; return r; } };
  // also for the web page, which gives a silent tunnel up: a rate-limit reply is not silence
  assert.equal((await waitForReceipt(rpc, '0xaa', { pollMs: 1, retrySilent: false })).block, 16);
  const other = Object.assign(new Error('invalid argument'), { code: -32602 });
  await assert.rejects(waitForReceipt({ request: async () => { throw other; } }, '0xaa', { pollMs: 1 }), /invalid argument/);
});
