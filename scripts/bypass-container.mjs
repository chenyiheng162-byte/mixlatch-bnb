// The 17 attempts of scripts/bypass.mjs again, without the Node guard, from inside containers:
// once with Docker's normal network (control group) and once with `--network none`, where the only
// thing shared with the outside is the directory holding the socket of `mixlatch serve`.
// The listeners run on this machine, outside the container. Then one ordinary request is made
// from the closed container through that socket, to show it can still do its job.
// The RPC behind the socket is a stand-in here: no tunnel, no internet.
//   node scripts/bypass-container.mjs [--write]      needs Docker on Linux
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runBypass } from './bypass.mjs';
import { createRpcServer } from '../src/serve.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const docker = process.env.DOCKER ?? 'docker';
const image = process.env.IMAGE ?? 'node:24';
// The host's address on Docker's default bridge: reachable from an ordinary container.
const host = process.env.BRIDGE_HOST ?? execFileSync(docker, ['network', 'inspect', 'bridge', '-f', '{{(index .IPAM.Config 0).Gateway}}'], { encoding: 'utf8' }).trim();
const open = mkdtempSync(join(tmpdir(), 'mlc-')); // the attempts' own Unix socket
const shared = mkdtempSync(join(tmpdir(), 'mls-')); // the mixlatch socket
const run = (flags, args, stdio = ['ignore', 'ignore', 'inherit']) => spawn(docker, ['run', '--rm', ...flags, '-v', `${repo}:${repo}:ro`, '-w', repo, image, 'node', ...args], { stdio });
const normal = ['-v', `${open}:${open}`];
const closed = ['--network', 'none', '-v', `${shared}:${shared}`];

const server = createRpcServer({ request: async ({ method }) => (method === 'eth_chainId' ? '0x61' : '0x10') });
const socket = join(shared, 'rpc.sock');
try {
  const rows = await runBypass({ host, dir: open, columns: { network: [false, (a) => run(normal, a)], isolated: [false, (a) => run(closed, a)] } });
  server.listen(socket);
  await once(server, 'listening');
  const ask = "fetch('http://127.0.0.1:8545',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:1,method:'eth_chainId'})}).then(async r=>console.log(await r.text()))";
  const child = run(closed, ['examples/inside.mjs', socket, 'node', '-e', ask], ['ignore', 'pipe', 'inherit']);
  let text = '';
  child.stdout.on('data', (d) => { text += d; });
  await once(child, 'close');
  const rpcWorks = text.includes('"result":"0x61"');

  const word = (x) => (x ? 'reached' : 'stopped');
  console.log('| Attempt, no Node guard | Container with a network | Container with `--network none` |\n|---|---|---|');
  for (const r of rows) console.log(`| ${r.name} | ${word(r.network)} | ${word(r.isolated)} |`);
  console.log(`\nStopped in the closed container: ${rows.filter((r) => !r.isolated).length} of ${rows.length}. RPC through the shared socket from there: ${rpcWorks ? 'works' : 'FAILED'}.`);
  if (process.argv.includes('--write')) writeFileSync('docs/bypass-container.json', JSON.stringify({ at: new Date().toISOString(), image, platform: process.platform, rows, rpcWorks }, null, 2));
  // A control row that does not get out would make "stopped" meaningless.
  process.exitCode = rows.every((r) => r.network && !r.isolated) && rpcWorks ? 0 : 1;
} finally {
  server.close();
  rmSync(open, { recursive: true, force: true });
  rmSync(shared, { recursive: true, force: true });
}
