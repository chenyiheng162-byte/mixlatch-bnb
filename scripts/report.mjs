// Writes docs/measurements.json from measurements taken in this run only.
// docs/ROUTING_REPORT.md summarises that file. Read-only calls; nothing is signed or sent.
//   npm run report                      one tunnel, N=10 requests per flow
//   npm run report -- --rounds 3        3 or more tunnels, N=20 per flow and tunnel, one raw file per
//                                       tunnel in docs/latency/; then: node scripts/latency-summary.mjs --write
import { spawn } from 'node:child_process';
import diagnostics from 'node:diagnostics_channel';
import { once } from 'node:events';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { loadavg } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openMixnet } from '../src/mixnet.mjs';
import { armGuard } from '../src/guard.mjs';
import { createMixRpc } from '../src/transport.mjs';
import { CHAINS, MULTICALL3, walletStatus } from '../src/bnb.mjs';

const arg = process.argv.indexOf('--rounds');
const ROUNDS = Number((arg > 0 ? process.argv[arg + 1] : process.env.ROUNDS) || 0);
const N = Number(process.env.N ?? (ROUNDS ? 20 : 10));
const BUDGET = Number(process.env.BUDGET_MS ?? (ROUNDS ? 900_000 : 600_000));
const OUT = process.env.OUT ?? 'docs/measurements.json';
const MAX_FAILURES_IN_A_ROW = 10;

// Each tunnel gets its own process. Every round leaves a file, also one that failed, and
// rounds are added (at most ROUNDS + 4) until ROUNDS different exit addresses have been seen.
if (ROUNDS) {
  const batch = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '');
  const dir = process.env.LATENCY_DIR ?? 'docs/latency';
  const exits = new Set();
  // Node's proxy variables would put a local proxy in the path and hide the real hosts in the
  // connection log, so rounds always run without them.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(https?|all|no)_proxy$|^NODE_USE_ENV_PROXY$/i.test(k)));
  for (let i = 1; i <= ROUNDS || (exits.size < ROUNDS && i <= ROUNDS + 4); i++) {
    const out = join(dir, `${batch}-r${i}.json`);
    const at = new Date().toISOString();
    console.error(`round ${i}: new tunnel -> ${out}`);
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...env, ROUNDS: '', N: String(N), BUDGET_MS: String(BUDGET), OUT: out }, stdio: 'inherit' });
    const kill = setTimeout(() => child.kill('SIGKILL'), BUDGET + 240_000);
    const [code, signal] = await once(child, 'exit');
    clearTimeout(kill);
    const data = existsSync(out) ? JSON.parse(readFileSync(out)) : { at, planned: N, flows: {} };
    if (!data.done && !data.setupError) {
      data.aborted ??= `the round's process ended early (${signal ?? `exit ${code}`})`;
      mkdirSync(dir, { recursive: true });
      writeFileSync(out, JSON.stringify(data, null, 2));
    }
    if (data.exitIp) exits.add(data.exitIp);
  }
  console.error(`${exits.size} different exit address(es)`);
  process.exit(exits.size >= ROUNDS ? 0 : 1);
}

const who = '0x000000000000000000000000000000000000dEaD';
const ECHO = 'https://api.ipify.org?format=json';
const post = (method, params = []) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
const mask = (ip) => ip.includes(':') ? ip.split(':').slice(0, 2).join(':') + ':…' : ip.split('.').slice(0, 2).join('.') + '.x.x';

// The calls the product itself makes: the Multicall3 eth_call behind status, watch
// and the web demo, and the receipt poll of a relay. The call data is taken from
// walletStatus rather than written out again. eth_sendRawTransaction is not here:
// repeating it needs newly signed transactions (one run is in broadcast-run.txt).
const statusCall = async (chain) => {
  let request;
  await walletStatus({ request: async (r) => { request = r; throw new Error('captured'); } }, chain, who).catch(() => {});
  return post(request.method, request.params);
};
const relayed = '0x7655da0fea3081d4deb0769a78097b72dcb74440730bd2edac1c0f6584affe0c';
const flows = [
  ['BSC testnet eth_call (wallet status)', CHAINS['bsc-testnet'].endpoints[0], await statusCall('bsc-testnet')],
  ['BSC mainnet eth_call (wallet status)', CHAINS.bsc.endpoints[0], await statusCall('bsc')],
  ['opBNB eth_call (wallet status)', CHAINS.opbnb.endpoints[0], await statusCall('opbnb')],
  ['BSC testnet eth_getTransactionCount (signing preflight)', CHAINS['bsc-testnet'].endpoints[0], post('eth_getTransactionCount', [who, 'pending'])],
  ['BSC testnet eth_getTransactionReceipt', CHAINS['bsc-testnet'].endpoints[0], post('eth_getTransactionReceipt', [relayed])],
  ['BSC testnet eth_gasPrice', CHAINS['bsc-testnet'].endpoints[0], post('eth_gasPrice')],
  // the official dataseed nodes decline eth_getLogs, so this one asks the second endpoint
  ['BSC testnet eth_getLogs (latest block)', CHAINS['bsc-testnet'].endpoints[1], post('eth_getLogs', [{ address: MULTICALL3, fromBlock: 'latest', toBlock: 'latest' }])],
];
const timed = async (f, u, o) => {
  const s = performance.now();
  try {
    const r = await Promise.race([f(u, o), new Promise((_, j) => setTimeout(() => j(new Error('timeout')), 45_000).unref())]);
    const body = await r.text();
    const ms = Math.round(performance.now() - s);
    const reply = JSON.parse(body);
    // a JSON-RPC result, or the echo service's address
    const answered = !reply.error && (reply.result ?? reply.ip) != null;
    return { ok: r.ok && answered, ms, body, ...(!(r.ok && answered) && { error: reply.error?.message ?? `HTTP ${r.status}, no result` }) };
  } catch (e) { return { ok: false, ms: Math.round(performance.now() - s), error: String(e.message ?? e) }; }
};

// Every TCP socket this process opens, sorted by the phase it was opened in.
let phase = 'baseline';
const sockets = {};
diagnostics.subscribe('net.client.socket', ({ socket }) => {
  const at = phase;
  socket.once('connect', () => {
    const key = `${at} ${socket._host ?? socket.remoteAddress}:${socket.remotePort}`;
    sockets[key] = (sockets[key] ?? 0) + 1;
  });
});

// Clearnet baselines run first, because the guard forbids them afterwards.
const clearIp = JSON.parse((await timed(fetch, ECHO)).body).ip;
const clear = {};
for (const [name, u, o] of flows) { clear[name] = []; for (let i = 0; i < N; i++) clear[name].push(await timed(fetch, u, o)); }
console.error('clearnet baseline done');

phase = 'setup';
const data = { at: new Date().toISOString(), node: process.version, planned: N, flowNames: flows.map(([name]) => name), load: loadavg().map((x) => Math.round(x)),
  // a home address is not for a public repository; the routing-check workflow sets SHOW_IPS
  clearIp: process.env.SHOW_IPS ? clearIp : 'withheld', sameIp: null, mixIp: null, exitIp: null, flows: {}, wallet: null, bypass: [] };
let guard;
const save = () => {
  mkdirSync(dirname(OUT), { recursive: true });
  data.sockets = sockets;
  data.blocked = (guard?.blocked ?? []).map((b) => `${b.kind} ${b.target}`);
  writeFileSync(OUT, JSON.stringify(data, null, 2));
};
// The Nym client names the exit service it connected to (the IPR) only in its console output.
for (const level of ['log', 'info', 'debug', 'warn']) {
  const write = console[level];
  console[level] = (...args) => {
    const m = /IPR connected: (\S+)/.exec(args.join(' '));
    if (m) data.ipr = m[1];
    write.apply(console, args);
  };
}
let s = Date.now();
let mix;
try { mix = await openMixnet(); }
catch (e) {
  data.setupError = String(e?.message ?? e);
  save();
  console.error('tunnel failed', data.setupError);
  process.exit(1);
}
const setupMs = data.setupMs = Date.now() - s;
guard = armGuard();
phase = 'app';
console.error('tunnel up', setupMs);

// The address the echo service sees through the tunnel is the exit's: public infrastructure,
// so it is kept in full, unless it equals ours (then routing failed and it is not written).
const echo = async () => {
  const r = await timed(mix.fetch, ECHO);
  if (r.ok) {
    const ip = JSON.parse(r.body).ip;
    data.sameIp = ip === clearIp;
    data.mixIp = process.env.SHOW_IPS ? ip : mask(ip);
    data.exitIp = data.sameIp ? null : ip;
  }
  console.error('echo', r.ok, r.ms);
  save();
};

for (const [label, fn] of [
  ['global fetch', () => fetch(CHAINS.bsc.endpoints[0], post('eth_blockNumber'))],
  ['raw TCP socket', async () => { const net = await import('node:net'); await new Promise((res, rej) => net.connect(443, '192.0.2.1').on('connect', res).on('error', rej)); }],
  ['dns.lookup', async () => { const dns = await import('node:dns/promises'); await dns.lookup('example.com'); }],
  ['node:https', async () => { const https = await import('node:https'); await new Promise((res, rej) => https.get('https://api.ipify.org', res).on('error', rej)); }],
]) {
  try { await fn(); data.bypass.push({ label, blocked: false }); }
  catch (e) { data.bypass.push({ label, blocked: true, error: String(e.cause?.message ?? e.message) }); }
}
save();

await echo();
const started = Date.now(); // the time budget is for the requests, not for opening the tunnel
const contacted = new Set();
let failures = 0;
for (let i = 0; i < N && Date.now() - started < BUDGET && !data.aborted; i++) {
  for (const [name, u, o] of flows) {
    if (Date.now() - started > BUDGET) break;
    const r = await timed(mix.fetch, u, o);
    (data.flows[name] ??= { url: new URL(u).host, cold: !contacted.has(new URL(u).host), clear: clear[name].map(({ ok, ms }) => ({ ok, ms })), mix: [] }).mix.push({ ok: r.ok, ms: r.ms, error: r.error });
    contacted.add(new URL(u).host);
    console.error(name, r.ok, r.ms);
    failures = r.ok ? 0 : failures + 1;
    if (failures >= MAX_FAILURES_IN_A_ROW) data.aborted = `stopped after ${failures} failed requests in a row`;
    save();
    if (data.aborted) break;
  }
  if (!data.mixIp && !data.aborted) await echo();
}
if (Date.now() - started >= BUDGET) data.aborted ??= `time budget of ${BUDGET / 1000} s used up`;
if (!ROUNDS && !process.env.OUT && Date.now() - started < BUDGET) {
  const attempts = [];
  const rpc = createMixRpc({ endpoints: CHAINS['bsc-testnet'].endpoints, fetch: mix.fetch, attempts: 3, timeoutMs: 40_000, onAttempt: (a) => attempts.push({ host: new URL(a.url).host, ok: a.ok, ms: a.ms }) });
  try { data.wallet = { status: await walletStatus(rpc, 'bsc-testnet', who), attempts }; }
  catch (e) { data.wallet = { error: e.message, attempts }; }
}
data.done = true;
save();
console.error('done');
process.exit(0);
