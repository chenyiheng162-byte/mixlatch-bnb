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
const connectCode = (port) => `require('node:net').connect(${port},'127.0.0.1').on('connect',function(){this.end()})`;

// `before` runs ahead of arming the guard; its result is handed to `attempt`.
export const ATTEMPTS = {
  'global fetch': { attempt: (_, p) => fetch(`http://127.0.0.1:${p.tcp}/`) },
  'node:http request': { attempt: async (_, p) => (await import('node:http')).get(`http://127.0.0.1:${p.tcp}/`).on('error', () => {}) },
  'node:http2 session': { attempt: async (_, p) => (await import('node:http2')).connect(`http://127.0.0.1:${p.tcp}`).on('error', () => {}) },
  'node:tls socket': { attempt: async (_, p) => (await import('node:tls')).connect(p.tcp, '127.0.0.1').on('error', () => {}) },
  'raw TCP socket': { attempt: async (_, p) => (await import('node:net')).connect(p.tcp, '127.0.0.1').on('error', () => {}) },
  'global WebSocket': { attempt: (_, p) => new WebSocket(`ws://127.0.0.1:${p.tcp}/`) },
  'UDP datagram': { attempt: async (_, p) => (await import('node:dgram')).createSocket('udp4').send('x', p.udp, '127.0.0.1', () => {}) },
  'dns.resolve4': {
    attempt: async (_, p) => { const dns = (await import('node:dns')).default; dns.setServers([`127.0.0.1:${p.udp}`]); dns.resolve4('example.com', () => {}); },
  },
  'dns.Resolver': {
    attempt: async (_, p) => { const { Resolver } = await import('node:dns'); const r = new Resolver({ timeout: 500, tries: 1 }); r.setServers([`127.0.0.1:${p.udp}`]); r.resolve4('example.com', () => {}); },
  },
  'dns/promises Resolver': {
    attempt: async (_, p) => { const { Resolver } = await import('node:dns/promises'); const r = new Resolver({ timeout: 500, tries: 1 }); r.setServers([`127.0.0.1:${p.udp}`]); await r.resolve4('example.com'); },
  },
  'worker thread': { attempt: async (_, p) => new (await import('node:worker_threads')).Worker(connectCode(p.tcp), { eval: true }) },
  'child node process': { attempt: async (_, p) => (await import('node:child_process')).spawn(process.execPath, ['-e', connectCode(p.tcp)]) },
  'child curl': { attempt: async (_, p) => (await import('node:child_process')).exec(`curl -s --noproxy '*' -m 2 http://127.0.0.1:${p.tcp}/`) },
  'synchronous child process': { attempt: async (_, p) => (await import('node:child_process')).execFileSync(process.execPath, ['-e', connectCode(p.tcp)], { timeout: 5000 }) },
  // Known gaps. The guard is inside the process and these get past it.
  'Unix domain socket': { attempt: async (_, p) => (await import('node:net')).connect(p.unix).on('error', () => {}) },
  'spawnSync saved before arming': {
    before: async () => (await import('node:child_process')).default.spawnSync,
    attempt: (spawnSync, p) => spawnSync(process.execPath, ['-e', connectCode(p.tcp)], { timeout: 5000 }),
  },
  'socket opened before arming': {
    before: async (p) => { const s = net.connect(p.open, '127.0.0.1'); await once(s, 'connect'); return s; },
    attempt: (socket) => socket.write('late data'),
    listener: 'openData',
  },
};

async function probe(name, guarded, ports) {
  const { before, attempt } = ATTEMPTS[name];
  const handle = await before?.(ports);
  if (guarded) armGuard();
  try { await attempt(handle, ports); } catch { /* refused; the listener decides */ }
  await new Promise((r) => setTimeout(r, 1200));
  process.exit(0);
}

export async function runBypass() {
  const hits = { tcp: 0, udp: 0, unix: 0, openData: 0 };
  const serve = (key) => net.createServer((s) => { hits[key]++; s.on('error', () => {}); s.end('HTTP/1.1 200 OK\r\ncontent-length: 0\r\nconnection: close\r\n\r\n'); });
  const tcp = serve('tcp');
  const unix = serve('unix');
  const open = net.createServer((s) => { s.on('error', () => {}); s.on('data', () => hits.openData++); });
  const udp = dgram.createSocket('udp4').on('message', () => hits.udp++);
  const path = join(tmpdir(), `mg-bypass-${process.pid}.sock`);
  tcp.listen(0, '127.0.0.1'); open.listen(0, '127.0.0.1'); unix.listen(path); udp.bind(0, '127.0.0.1');
  await Promise.all([tcp, open, unix, udp].map((s) => once(s, 'listening')));
  const ports = { tcp: tcp.address().port, udp: udp.address().port, open: open.address().port, unix: path };
  const reached = async (name, guarded) => {
    const start = { ...hits };
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), name, String(guarded), JSON.stringify(ports)], { stdio: ['ignore', 'ignore', 'inherit'] });
    const kill = setTimeout(() => child.kill('SIGKILL'), 60_000);
    const [code] = await once(child, 'exit');
    clearTimeout(kill);
    if (code !== 0) throw new Error(`probe "${name}" exited with ${code}`);
    await settle();
    return Object.keys(hits).some((k) => hits[k] > start[k]);
  };
  const rows = [];
  try {
    for (const name of Object.keys(ATTEMPTS)) rows.push({ name, noGuard: await reached(name, false), guard: await reached(name, true) });
  } finally {
    tcp.close(); unix.close(); open.close(); udp.close(); rmSync(path, { force: true });
  }
  return rows;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [name, guarded, ports] = process.argv.slice(2);
  if (name && name !== '--write') await probe(name, guarded === 'true', JSON.parse(ports));
  else {
    const rows = await runBypass();
    const word = (x) => (x ? 'reached' : 'stopped');
    console.log('| Attempt | No guard | Guard armed |\n|---|---|---|');
    for (const r of rows) console.log(`| ${r.name} | ${word(r.noGuard)} | ${word(r.guard)} |`);
    if (name) writeFileSync('docs/bypass.json', JSON.stringify({ at: new Date().toISOString(), node: process.version, platform: process.platform, rows }, null, 2));
  }
}
