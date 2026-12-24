import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRpcServer } from '../src/serve.mjs';

const inside = fileURLToPath(new URL('../examples/inside.mjs', import.meta.url));
const body = JSON.stringify({ id: 1, method: 'eth_chainId' });

async function onSocket(t) {
  const dir = mkdtempSync(join(tmpdir(), 'mli-'));
  const path = join(dir, 'rpc.sock');
  const server = createRpcServer({ request: async () => '0x61' }).listen(path);
  await once(server, 'listening');
  t.after(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });
  return path;
}

test('a program started by inside.mjs reaches the socket through a local port, and its exit code is passed on', async (t) => {
  const path = await onSocket(t);
  const port = 20000 + Math.floor(Math.random() * 20000);
  const program = `fetch('http://127.0.0.1:${port}',{method:'POST',headers:{'content-type':'application/json'},body:${JSON.stringify(body)}}).then(async r=>{console.log(await r.text());process.exit(7)})`;
  const child = spawn(process.execPath, [inside, path, process.execPath, '-e', program], { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, MIXLATCH_PORT: String(port) } });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  const [code] = await once(child, 'close');
  assert.equal(JSON.parse(out).result, '0x61');
  assert.equal(code, 7);
});

test('the socket still refuses foreign Host headers and browsers', async (t) => {
  const socketPath = await onSocket(t);
  const status = async (headers) => {
    const req = http.request({ socketPath, method: 'POST', headers: { 'content-type': 'application/json', ...headers } }).end(body);
    const [res] = await once(req, 'response');
    res.resume();
    return res.statusCode;
  };
  assert.equal(await status({ host: '127.0.0.1:8545' }), 200);
  assert.equal(await status({ host: 'evil.example' }), 403);
  assert.equal(await status({ host: '127.0.0.1.evil.example' }), 403);
  assert.equal(await status({ host: 'localhost', origin: 'https://evil.example' }), 403);
});
