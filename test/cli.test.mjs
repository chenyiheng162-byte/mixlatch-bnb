// The command line as a user runs it. The mixnet is replaced by a stand-in node in the same
// process, through a module hook, so nothing here touches the network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const bin = fileURLToPath(new URL('../bin/mixlatch.mjs', import.meta.url));
const viem = import.meta.resolve('viem');

// `status` is the receipt status the stand-in node reports for any transaction
function standIn(status = '0x1', refusal = '', code = -32000) {
  const dir = mkdtempSync(join(tmpdir(), 'mixlatch-cli-'));
  const mixnet = `import { encodeAbiParameters, parseAbiParameters, keccak256 } from ${JSON.stringify(viem)};
export async function openMixnet() {
  console.error('stand-in tunnel opened');
  return { fetch: async (url, { body }) => {
    const { method, params } = JSON.parse(body);
    if (method === 'eth_call') {
      const word = (v) => encodeAbiParameters(parseAbiParameters('uint256'), [v]);
      const result = encodeAbiParameters(parseAbiParameters('(bool,bytes)[]'), [[[true, word(97n)], [true, word(16n)], [true, word(0n)]]]);
      return { ok: true, json: async () => ({ result }) };
    }
    const refusal = ${JSON.stringify(refusal)};
    if (refusal && method === 'eth_sendRawTransaction') return { ok: true, json: async () => ({ error: { code: ${JSON.stringify(code)}, message: refusal } }) };
    if (refusal) return { ok: true, json: async () => ({ result: null }) };
    const result = method === 'eth_sendRawTransaction' ? keccak256(params[0]) : { blockNumber: '0x1', status: ${JSON.stringify(status)}, gasUsed: '0x5208' };
    return { ok: true, json: async () => ({ result }) };
  } };
}`;
  writeFileSync(join(dir, 'mixnet.mjs'), mixnet);
  writeFileSync(join(dir, 'hooks.mjs'), `export const resolve = (specifier, context, next) => specifier.endsWith('/src/mixnet.mjs')
  ? { url: ${JSON.stringify(pathToFileURL(join(dir, 'mixnet.mjs')).href)}, shortCircuit: true } : next(specifier, context);`);
  writeFileSync(join(dir, 'register.mjs'), `import { register } from 'node:module'; register('./hooks.mjs', import.meta.url);`);
  const env = { ...process.env };
  delete env.MIXLATCH_WORKER;
  const args = (...rest) => ['--import', pathToFileURL(join(dir, 'register.mjs')).href, bin, ...rest];
  return { dir, env, args };
}
function runWithNode(command, arg, ...node) {
  const { dir, env, args } = standIn(...node);
  const run = spawnSync(process.execPath, args(command, 'bsc-testnet', arg), { encoding: 'utf8', env, timeout: 60_000 });
  rmSync(dir, { recursive: true });
  return run;
}
const broadcast = (rawTx, status, refusal, code) => runWithNode('broadcast', rawTx, status, refusal, code);
const RAW = `0x${'ab'.repeat(110)}`;

test('a short address gets a format hint, not a checksum warning', () => {
  const { status, stderr } = runWithNode('status', '0x1234');
  assert.equal(status, 2);
  assert.doesNotMatch(stderr, /checksum|tunnel/);
  assert.match(stderr, /40 hex/);
});

test('status looks up a pasted address without the surrounding spaces', () => {
  const address = '0x000000000000000000000000000000000000dEaD';
  const { status, stdout, stderr } = runWithNode('status', `  ${address}  `);
  assert.equal(status, 0, stderr);
  assert.equal(JSON.parse(stdout).address, address);
});

test('broadcast refuses what is not a transaction before it opens a tunnel', () => {
  for (const bad of ['0x1234', `0x${'11'.repeat(32)}`, 'hello']) {
    const { status, stderr } = broadcast(bad);
    assert.equal(status, 2);
    assert.match(stderr, /nothing was sent/);
    assert.doesNotMatch(stderr, /tunnel|may still have been sent/);
  }
});

test('a reverted transaction is reported as reverted, not as possibly unsent', () => {
  const { status, stderr } = broadcast(RAW, '0x0');
  assert.equal(status, 1);
  assert.match(stderr, /stand-in tunnel opened/);
  assert.match(stderr, /transaction reverted/);
  assert.doesNotMatch(stderr, /may still have been sent|safe to run/);
});

test('a transaction the node refuses is reported as refused, unless its nonce is already used', () => {
  const refused = broadcast(RAW, undefined, 'insufficient funds for gas * price + value');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /the node refused it: insufficient funds/);
  assert.doesNotMatch(refused.stderr, /may still have been sent|safe to run/);
  const used = broadcast(RAW, undefined, 'nonce too low');
  assert.equal(used.status, 1);
  assert.match(used.stderr, /may still have been sent/);
  assert.doesNotMatch(used.stderr, /refused it/);
  // a rate limit says nothing about a copy whose reply was lost earlier
  const limited = broadcast(RAW, undefined, 'limit exceeded', -32005);
  assert.equal(limited.status, 1);
  assert.match(limited.stderr, /may still have been sent/);
  assert.doesNotMatch(limited.stderr, /refused it/);
});

test('a confirmed transaction exits cleanly', () => {
  const { status, stdout } = broadcast(RAW);
  assert.equal(status, 0);
  assert.equal(JSON.parse(stdout).success, true);
});

test('a mistyped address or poll interval is refused before a tunnel is opened', () => {
  const cli = (args, extra = {}) => spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', env: { ...process.env, ...extra }, timeout: 30_000 });
  const typo = cli(['status', 'bsc-testnet', '0x000000000000000000000000000000000000DeaD']);
  assert.equal(typo.status, 2);
  assert.match(typo.stderr, /checksum/);
  const interval = cli(['watch', 'bsc-testnet', '0x000000000000000000000000000000000000dEaD'], { MIXLATCH_POLL_MS: '30s' });
  assert.equal(interval.status, 2);
  assert.match(interval.stderr, /MIXLATCH_POLL_MS/);
  assert.doesNotMatch(typo.stderr + interval.stderr, /opening mixnet tunnel/);
});

test('the signing example refuses a mistyped recipient before it reads a key or opens a tunnel', () => {
  const example = fileURLToPath(new URL('../examples/sign-and-relay.mjs', import.meta.url));
  const env = { ...process.env, MIXLATCH_KEY_FILE: join(tmpdir(), 'mixlatch-no-such-key') };
  delete env.MIXLATCH_WORKER;
  const run = spawnSync(process.execPath, [example, '--to', '0x000000000000000000000000000000000000DeaD'], { encoding: 'utf8', env, timeout: 30_000 });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /checksum/);
  assert.doesNotMatch(run.stderr, /tunnel|testnet key/);
});

test('testnet-tx.mjs says in one line what is wrong, without a stack trace', () => {
  const script = fileURLToPath(new URL('../scripts/testnet-tx.mjs', import.meta.url));
  const home = mkdtempSync(join(tmpdir(), 'mixlatch-home-'));
  const run = (arg, extra = {}) => spawnSync(process.execPath, [script, ...(arg ? [arg] : [])], { encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home, GAS_GWEI: '', ...extra }, timeout: 30_000 });
  const refused = (r, message) => {
    assert.equal(r.status, 2, r.stderr);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, message);
    assert.equal(r.stderr.trim().split('\n').length, 1, r.stderr);
  };
  refused(run(), /usage/);
  refused(run('0'), /testnet-tx\.mjs new/); // signing before a key was made
  const made = run('new');
  assert.equal(made.status, 0, made.stderr);
  assert.match(made.stdout, /^0x[0-9a-fA-F]{40}\n$/);
  refused(run('0', { GAS_GWEI: '0,1' }), /GAS_GWEI/);
  assert.match(run('0').stdout, /^0x[0-9a-f]+\n$/);
  rmSync(home, { recursive: true });
});

test('serve removes its Unix socket when it is stopped, so it can be started on the same path again', { skip: process.platform === 'win32', timeout: 60_000 }, async (t) => {
  const { dir, env, args } = standIn();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'rpc.sock');
  for (const signal of ['SIGINT', 'SIGTERM']) {
    const child = spawn(process.execPath, args('serve', 'bsc-testnet', path), { env, stdio: ['ignore', 'ignore', 'pipe'] });
    t.after(() => child.kill('SIGKILL'));
    let log = '';
    await new Promise((ready, failed) => {
      child.stderr.on('data', (d) => { log += d; if (log.includes('JSON-RPC for')) ready(); });
      child.on('exit', () => failed(new Error(`serve did not start: ${log}`)));
    });
    child.kill(signal);
    const [code] = await once(child, 'close');
    assert.equal(code, 0, `${signal}: ${log}`);
    assert.match(log, /blocked clearnet attempts: 0/);
    assert.equal(existsSync(path), false, `${signal} left the socket behind`);
  }
});
