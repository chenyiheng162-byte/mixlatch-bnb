// Writes docs/measurements.json from measurements taken in this run only.
// docs/ROUTING_REPORT.md summarises that file.
import diagnostics from 'node:diagnostics_channel';
import { writeFileSync, mkdirSync } from 'node:fs';
import { openMixnet } from '../src/mixnet.mjs';
import { armGuard } from '../src/guard.mjs';
import { createMixRpc } from '../src/transport.mjs';
import { CHAINS, walletStatus } from '../src/bnb.mjs';

const N = Number(process.env.N ?? 10);
const BUDGET = Number(process.env.BUDGET_MS ?? 600_000);
const t0 = Date.now();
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
];
const timed = async (f, u, o) => {
  const s = performance.now();
  try {
    const r = await Promise.race([f(u, o), new Promise((_, j) => setTimeout(() => j(new Error('timeout')), 45_000).unref())]);
    const body = await r.text();
    const ms = Math.round(performance.now() - s);
    const failed = /"error"\s*:/.test(body) || /"result"\s*:\s*null/.test(body);
    return { ok: r.ok && !failed, ms, body };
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
let s = Date.now();
const mix = await openMixnet();
const setupMs = Date.now() - s;
const guard = armGuard();
phase = 'app';
console.error('tunnel up', setupMs);

const data = { at: new Date().toISOString(), node: process.version, setupMs, // a home address is not for a public repository; the routing-check workflow sets SHOW_IPS
  clearIp: process.env.SHOW_IPS ? clearIp : 'withheld', sameIp: null, mixIp: null, flows: {}, wallet: null, bypass: [] };
const save = () => {
  mkdirSync('docs', { recursive: true });
  data.sockets = sockets;
  data.blocked = guard.blocked.map((b) => `${b.kind} ${b.target}`);
  writeFileSync('docs/measurements.json', JSON.stringify(data, null, 2));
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

const contacted = new Set();
for (let i = 0; i < N && Date.now() - t0 < BUDGET; i++) {
  for (const [name, u, o] of flows) {
    if (Date.now() - t0 > BUDGET) break;
    const r = await timed(mix.fetch, u, o);
    (data.flows[name] ??= { url: new URL(u).host, cold: !contacted.has(new URL(u).host), clear: clear[name].map(({ ok, ms }) => ({ ok, ms })), mix: [] }).mix.push({ ok: r.ok, ms: r.ms, error: r.error });
    contacted.add(new URL(u).host);
    console.error(name, r.ok, r.ms);
    save();
  }
  if (!data.mixIp) {
    const r = await timed(mix.fetch, ECHO);
    if (r.ok) { const ip = JSON.parse(r.body).ip; data.mixIp = process.env.SHOW_IPS ? ip : mask(ip); data.sameIp = ip === clearIp; }
    console.error('echo', r.ok, r.ms);
    save();
  }
}
if (Date.now() - t0 < BUDGET) {
  const attempts = [];
  const rpc = createMixRpc({ endpoints: CHAINS['bsc-testnet'].endpoints, fetch: mix.fetch, attempts: 3, timeoutMs: 40_000, onAttempt: (a) => attempts.push({ host: new URL(a.url).host, ok: a.ok, ms: a.ms }) });
  try { data.wallet = { status: await walletStatus(rpc, 'bsc-testnet', who), attempts }; }
  catch (e) { data.wallet = { error: e.message, attempts }; }
}
save();
console.error('done');
process.exit(0);
