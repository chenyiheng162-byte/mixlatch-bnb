import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPublicClient, custom, http as viemHttp } from 'viem';
import { createMixRpc, createRpcServer, MixRouteError } from '../src/index.mjs';
import { watchLoop, supervise, EXIT_REBUILD } from '../src/watch.mjs';

const ANSWERS = {
  eth_blockNumber: '0x10', eth_maxPriorityFeePerGas: '0x5f5e100', eth_getLogs: [],
  eth_getTransactionByHash: null, eth_feeHistory: { oldestBlock: '0x1', baseFeePerGas: ['0x0', '0x0'], gasUsedRatio: [0.5], reward: [['0x1']] },
};
const node = async (url, init) => {
  const { id, method } = JSON.parse(init.body);
  return { ok: true, json: async () => ({ jsonrpc: '2.0', id, result: ANSWERS[method] }) };
};
const mix = () => createMixRpc({ endpoints: ['https://a.example'], fetch: node });

const listen = async (rpc) => {
  const server = createRpcServer(rpc).listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, port: server.address().port };
};
const post = (port, body, headers = {}) => new Promise((resolve, reject) => {
  http.request({ host: '127.0.0.1', port, method: 'POST', headers: { 'content-type': 'application/json', ...headers } }, (res) => {
    let text = '';
    res.on('data', (d) => { text += d; }).on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text) }));
  }).on('error', reject).end(body);
});
const call = (method) => JSON.stringify({ jsonrpc: '2.0', id: 7, method, params: [] });

test('standard read calls work through a viem transport and through the local server', async () => {
  const { server, port } = await listen(mix());
  try {
    for (const transport of [custom(mix()), viemHttp(`http://127.0.0.1:${port}`)]) {
      const client = createPublicClient({ transport });
      assert.equal(await client.getBlockNumber({ cacheTime: 0 }), 16n);
      assert.deepEqual(await client.getLogs(), []);
      assert.equal(await client.estimateMaxPriorityFeePerGas(), 100000000n);
      assert.equal((await client.getFeeHistory({ blockCount: 1, rewardPercentiles: [50] })).oldestBlock, 1n);
      await assert.rejects(client.getTransaction({ hash: `0x${'aa'.repeat(32)}` }), /could not be found/);
    }
  } finally { server.close(); }
});

test('a node that declines with "limit exceeded" passes the call to the next one', async () => {
  const seen = [];
  const limited = async () => ({ ok: true, json: async () => ({ error: { code: -32005, message: 'limit exceeded' } }) });
  const endpoints = ['https://a.example', 'https://b.example'];
  const rpc = createMixRpc({ endpoints, fetch: (u, i) => { seen.push(u); return u === endpoints[0] ? limited() : node(u, i); } });
  assert.deepEqual(await rpc.request({ method: 'eth_getLogs' }), []);
  assert.deepEqual(seen, endpoints);
  await assert.rejects(createMixRpc({ endpoints, fetch: limited }).request({ method: 'eth_getLogs' }), /limit exceeded/);
});

test('local server refuses signing methods, browsers and foreign Host headers', async () => {
  let forwarded = 0;
  const { server, port } = await listen(createMixRpc({ endpoints: ['https://a.example'], fetch: (u, i) => { forwarded++; return node(u, i); } }));
  try {
    for (const method of ['eth_sendTransaction', 'eth_sign', 'eth_accounts', 'personal_sign']) {
      assert.equal((await post(port, call(method))).body.error.code, -32601);
    }
    assert.equal((await post(port, call('eth_blockNumber'), { origin: 'https://evil.example' })).status, 403);
    assert.equal((await post(port, call('eth_blockNumber'), { host: `evil.example:${port}` })).status, 403);
    assert.equal((await post(port, call('eth_blockNumber'), { 'content-type': 'text/plain' })).status, 415);
    assert.equal(forwarded, 0);
    const batch = await post(port, `[${call('eth_blockNumber')},${call('eth_sign')}]`);
    assert.deepEqual([batch.body[0].result, batch.body[1].error.code], ['0x10', -32601]);
    assert.equal((await post(port, 'not json')).body.error.code, -32700);
    assert.equal(server.address().address, '127.0.0.1');
  } finally { server.close(); }
});

test('local server survives a client that disconnects mid-request', async () => {
  const { server, port } = await listen(mix());
  try {
    const half = http.request({ host: '127.0.0.1', port, method: 'POST', headers: { 'content-type': 'application/json', 'content-length': 100 } });
    half.on('error', () => {});
    half.write('{');
    await once(server, 'request');
    half.destroy();
    await new Promise((r) => setTimeout(r, 100));
    assert.equal((await post(port, call('eth_blockNumber'))).body.result, '0x10');
  } finally { server.close(); }
});

test('watch survives a failed poll and asks for a new tunnel after repeated ones', async () => {
  const sleep = async () => {};
  const script = (...steps) => async () => { if (!steps.shift()) throw new MixRouteError('down', []); };
  let errors = 0;
  assert.equal(await watchLoop({ poll: script(true, false, true, false, true), rounds: 5, onError: () => errors++, sleep }), 0);
  assert.equal(errors, 2);
  assert.equal(await watchLoop({ poll: script(true, false, false, true), rounds: 4, sleep }), EXIT_REBUILD);
  const nodeError = async () => { throw Object.assign(new Error('header not found'), { code: -32000 }); };
  assert.equal(await watchLoop({ poll: nodeError, sleep }), EXIT_REBUILD);
  await assert.rejects(watchLoop({ poll: async () => { throw new Error('endpoint is on chain 1'); }, sleep }), /chain 1/);
});

test('supervisor starts again only when asked to rebuild', async () => {
  const codes = [EXIT_REBUILD, EXIT_REBUILD, 1];
  const waits = [];
  assert.equal(await supervise(async () => codes.shift(), { sleep: async (ms) => waits.push(ms) }), 1);
  assert.deepEqual(waits, [10_000, 20_000]);
});

test('a one-shot command gives up after its share of dead tunnels', async () => {
  let runs = 0;
  assert.equal(await supervise(async () => { runs++; return EXIT_REBUILD; }, { maxRuns: 3, sleep: async () => {} }), 1);
  assert.equal(runs, 3);
});

// Runs `inWorkers` in its own process, because it installs signal handlers. The worker prints a line per run.
const supervised = (worker, options, whenRunning) => new Promise((resolve) => {
  const dir = mkdtempSync(join(tmpdir(), 'mixlatch-worker-'));
  const script = join(dir, 'worker.mjs');
  writeFileSync(script, `console.log('run'); ${worker}`);
  const main = join(dir, 'main.mjs');
  writeFileSync(main, `import { inWorkers } from ${JSON.stringify(new URL('../src/watch.mjs', import.meta.url).href)}; process.exit(await inWorkers(${JSON.stringify(script)}, { sleep: async () => {}, maxRuns: 3, ${options} }));`);
  const parent = spawn(process.execPath, [main], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  parent.stdout.on('data', (d) => { out += d; whenRunning?.(parent); });
  parent.on('close', (exit) => { rmSync(dir, { recursive: true }); resolve({ exit, runs: out.split('run').length - 1 }); });
});
const CRASH = "process.kill(process.pid, 'SIGKILL'); setInterval(() => {}, 1000);";

test('a crashed worker is restarted by default, and never when it may have sent something', async () => {
  assert.deepEqual(await supervised(CRASH, ''), { exit: 1, runs: 3 });
  assert.deepEqual(await supervised(CRASH, 'onCrash: () => 1'), { exit: 1, runs: 1 });
});

test('a command cut short by a signal does not report success; watch does', async () => {
  const wait = 'setInterval(() => {}, 1000);';
  assert.deepEqual(await supervised(wait, '', (p) => p.kill('SIGTERM')), { exit: 130, runs: 1 });
  assert.deepEqual(await supervised(wait, 'stopCode: 0', (p) => p.kill('SIGTERM')), { exit: 0, runs: 1 });
});

test('a multi-byte character split over two chunks reaches the node intact', async () => {
  const { server, port } = await listen({ request: async ({ params }) => params[0] });
  try {
    const bytes = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'echo', params: ['中文'] }));
    const cut = bytes.indexOf(Buffer.from('中')) + 1;
    const text = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method: 'POST', headers: { 'content-type': 'application/json' } }, (res) => {
        let out = '';
        res.setEncoding('utf8').on('data', (d) => { out += d; }).on('end', () => resolve(out));
      }).on('error', reject);
      req.write(bytes.subarray(0, cut));
      setTimeout(() => req.end(bytes.subarray(cut)), 50);
    });
    assert.equal(JSON.parse(text).result, '中文');
  } finally { server.close(); }
});
