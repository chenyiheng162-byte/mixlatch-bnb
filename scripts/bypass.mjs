// Which ways around the mixnet does the Node guard stop? Each attempt runs in its
// own process, once without the guard and once with it, against listeners on the
// loopback address. "Reached" is counted by the listener, not by the client, so no
// internet and no tunnel are needed.
//   npm run bypass      prints the table (add `-- --write` to update docs/bypass.json)
import { spawn } from 'node:child_process';
import net from 'node:net';
import dgram from 'node:dgram';
import { once } from 'node:events';
import { writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { armGuard } from '../src/guard.mjs';

const settle = () => new Promise((r) => setTimeout(r, 400));
const connectCode = (p) => `require('node:net').connect(${p.tcp},'${p.host}').on('connect',function(){this.end()})`;

// `before` runs ahead of arming the guard; its result is handed to `attempt`.
export const ATTEMPTS = {
  'global fetch': { attempt: (_, p) => fetch(`http://${p.host}:${p.tcp}/`) },
  'node:http request': { attempt: async (_, p) => (await import('node:http')).get(`http://${p.host}:${p.tcp}/`).on('error', () => {}) },
  'node:http2 session': { attempt: async (_, p) => (await import('node:http2')).connect(`http://${p.host}:${p.tcp}`).on('error', () => {}) },
  'node:tls socket': { attempt: async (_, p) => (await import('node:tls')).connect(p.tcp, p.host).on('error', () => {}) },
  'raw TCP socket': { attempt: async (_, p) => (await import('node:net')).connect(p.tcp, p.host).on('error', () => {}) },
  'global WebSocket': { attempt: (_, p) => new WebSocket(`ws://${p.host}:${p.tcp}/`) },
  'UDP datagram': { attempt: async (_, p) => (await import('node:dgram')).createSocket('udp4').send('x', p.udp, p.host, () => {}) },
  'dns.resolve4': {
    attempt: async (_, p) => { const dns = (await import('node:dns')).default; dns.setServers([`${p.host}:${p.udp}`]); dns.resolve4('example.com', () => {}); },
  },
  'dns.Resolver': {
    attempt: async (_, p) => { const { Resolver } = await import('node:dns'); const r = new Resolver({ timeout: 500, tries: 1 }); r.setServers([`${p.host}:${p.udp}`]); r.resolve4('example.com', () => {}); },
  },
  'dns/promises Resolver': {
    attempt: async (_, p) => { const { Resolver } = await import('node:dns/promises'); const r = new Resolver({ timeout: 500, tries: 1 }); r.setServers([`${p.host}:${p.udp}`]); await r.resolve4('example.com'); },
  },
  'worker thread': { attempt: async (_, p) => new (await import('node:worker_threads')).Worker(connectCode(p), { eval: true }) },
  'child node process': { attempt: async (_, p) => (await import('node:child_process')).spawn(process.execPath, ['-e', connectCode(p)]) },
  'child curl': { attempt: async (_, p) => (await import('node:child_process')).exec(`curl -s --noproxy '*' -m 2 http://${p.host}:${p.tcp}/`) },
  'synchronous child process': { attempt: async (_, p) => (await import('node:child_process')).execFileSync(process.execPath, ['-e', connectCode(p)], { timeout: 5000 }) },
  // Known gaps. The guard is inside the process and these get past it.
  'Unix domain socket': { attempt: async (_, p) => (await import('node:net')).connect(p.unix).on('error', () => {}) },
  'spawnSync saved before arming': {
    before: async () => (await import('node:child_process')).default.spawnSync,
    attempt: (spawnSync, p) => spawnSync(process.execPath, ['-e', connectCode(p)], { timeout: 5000 }),
  },
  'socket opened before arming': {
    before: async (p) => { const s = net.connect(p.open, p.host); await once(s, 'connect'); return s; },
    attempt: (socket) => socket.write('late data'),
    listener: 'openData',
  },
};

async function probe(name, guarded, ports) {
  const { before, attempt } = ATTEMPTS[name];
  // In a closed container the connection fails outright; that is the result, not a broken probe.
  if (ports.isolated) process.on('uncaughtException', () => {});
  let handle;
  try { handle = await before?.(ports); } catch (e) { if (!ports.isolated) throw e; process.exit(0); } // no way out even before arming
  if (guarded) armGuard();
  try { await attempt(handle, ports); } catch { /* refused; the listener decides */ }
  await new Promise((r) => setTimeout(r, 1200));
  process.exit(0);
}

// `host` is the address the attempts aim at and the listeners bind to. `run` starts one probe;
// scripts/bypass-container.mjs passes its own, to start it in a container.
const local = (args) => spawn(process.execPath, args, { stdio: ['ignore', 'ignore', 'inherit'] });

export async function runBypass({ host = '127.0.0.1', dir = tmpdir(), columns = { noGuard: [false, local], guard: [true, local] } } = {}) {
  const hits = { tcp: 0, udp: 0, unix: 0, openData: 0 };
  const serve = (key) => net.createServer((s) => { hits[key]++; s.on('error', () => {}); s.end('HTTP/1.1 200 OK\r\ncontent-length: 0\r\nconnection: close\r\n\r\n'); });
  const tcp = serve('tcp');
  const unix = serve('unix');
  const open = net.createServer((s) => { s.on('error', () => {}); s.on('data', () => hits.openData++); });
  const udp = dgram.createSocket('udp4').on('message', () => hits.udp++);
  const path = join(dir, `mg-bypass-${process.pid}.sock`);
  tcp.listen(0, host); open.listen(0, host); unix.listen(path); udp.bind(0, host);
  await Promise.all([tcp, open, unix, udp].map((s) => once(s, 'listening')));
  const ports = { host, tcp: tcp.address().port, udp: udp.address().port, open: open.address().port, unix: path };
  const reached = async (name, [guarded, run]) => {
    const start = { ...hits };
    const child = run([fileURLToPath(import.meta.url), name, String(guarded), JSON.stringify({ ...ports, isolated: run !== local })]);
    const kill = setTimeout(() => child.kill('SIGKILL'), 60_000);
    const [code] = await once(child, 'exit');
    clearTimeout(kill);
    if (code !== 0) throw new Error(`probe "${name}" exited with ${code}`);
    await settle();
    return Object.keys(hits).some((k) => hits[k] > start[k]);
  };
  const rows = [];
  try {
    for (const name of Object.keys(ATTEMPTS)) {
      const row = { name };
      for (const [column, how] of Object.entries(columns)) row[column] = await reached(name, how);
      rows.push(row);
    }
  } finally {
    tcp.close(); unix.close(); open.close(); udp.close(); rmSync(path, { force: true });
  }
  return rows;
}

// What one row proves. If the attempt never reached the listener even without the guard, the
// environment stopped it (a sandbox that blocks UDP, say), so the guarded run proves nothing
// either way: that row is inconclusive, not "stopped".
export function verdict(row) {
  if (!row.noGuard) return 'inconclusive';
  return row.guard ? 'reached' : 'stopped';
}

// Rows split by what they prove, against the documented gaps. Conclusions about the guard are
// drawn only from rows whose control reached the listener.
export function judgeRows(rows, knownGaps) {
  const inconclusive = rows.filter((r) => verdict(r) === 'inconclusive').map((r) => r.name);
  const conclusive = rows.filter((r) => verdict(r) !== 'inconclusive');
  const failures = [
    ...conclusive.filter((r) => r.guard && !knownGaps.includes(r.name)).map((r) => `${r.name}: reached with the guard, and is not a documented gap`),
    ...conclusive.filter((r) => !r.guard && knownGaps.includes(r.name)).map((r) => `${r.name}: documented as getting past the guard, but was stopped`),
  ];
  return { inconclusive, failures };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [name, guarded, ports] = process.argv.slice(2);
  if (name && name !== '--write') await probe(name, guarded === 'true', JSON.parse(ports));
  else {
    const rows = await runBypass();
    console.log('| Attempt | No guard | Guard armed |\n|---|---|---|');
    for (const r of rows) {
      const v = verdict(r);
      console.log(`| ${r.name} | ${r.noGuard ? 'reached' : 'did not reach'} | ${v === 'inconclusive' ? 'inconclusive (control did not reach)' : v} |`);
    }
    const inconclusive = rows.filter((r) => verdict(r) === 'inconclusive').map((r) => r.name);
    if (inconclusive.length) console.log(`\nInconclusive in this environment (the control attempt never reached the listener, so the guard is neither credited nor blamed): ${inconclusive.join(', ')}.`);
    if (name) writeFileSync('docs/bypass.json', JSON.stringify({ at: new Date().toISOString(), node: process.version, platform: process.platform, rows }, null, 2));
  }
}
