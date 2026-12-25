// Drives the web demo's "Relay through mixnet" box in headless Chrome, muted: pastes a signed
// raw transaction, presses the button and prints what the page says. It signs nothing.
//   node scripts/web-relay.mjs <signed raw tx> [screenshot.png]
//   node scripts/web-relay.mjs --agent [screenshot.png]   presses "Register a test agent" instead: the page
//                                                       signs with a throwaway key and a real testnet transaction goes out
// Serves web/ on a loopback port itself; set DEMO=<url> to drive the published page instead.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const [raw, shot] = process.argv.slice(2);
if (!raw) { console.error('usage: web-relay.mjs <signed raw tx> | --agent [screenshot.png]'); process.exit(2); }
const agent = raw === '--agent';
const [button, box] = agent ? ['#agent', '#registration'] : ['#send', '#relay'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let url = process.env.DEMO;
let server;
if (!url) {
  const files = { '/': ['index.html', 'text/html'], '/tunnel.html': ['tunnel.html', 'text/html'], '/dist/page.js': ['dist/page.js', 'text/javascript'], '/dist/tunnel.js': ['dist/tunnel.js', 'text/javascript'] };
  server = createServer((req, res) => {
    const file = files[req.url];
    if (!file) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': file[1] }).end(readFileSync(new URL(`../web/${file[0]}`, import.meta.url)));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = `http://127.0.0.1:${server.address().port}/`;
}

const tmp = mkdtempSync(join(tmpdir(), 'mixlatch-web-'));
const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${tmp}`,
  '--mute-audio', '--disable-gpu', '--no-first-run', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
let code = 1;
try {
  let target;
  for (let i = 0; i < 480 && !target; i++) {
    await sleep(250);
    let port;
    try { port = readFileSync(join(tmp, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch { continue; }
    target = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((l) => l.find((t) => t.type === 'page')).catch(() => null);
  }
  if (!target) throw new Error('headless Chrome did not start');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const wait = new Map();
  ws.onmessage = ({ data }) => { const m = JSON.parse(data); if (m.id) { wait.get(m.id)(m); wait.delete(m.id); } };
  const send = (method, params = {}) => new Promise((ok, no) => { wait.set(++id, (m) => (m.error ? no(new Error(m.error.message)) : ok(m.result))); ws.send(JSON.stringify({ id, method, params })); });
  const js = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true })).result.value;
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 900, height: 1200, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  for (let i = 0; i < 240 && !(await js(`!!document.querySelector('${button}')?.onclick`)); i++) await sleep(500);
  await js(`${agent ? '' : `document.querySelector('#raw').value = ${JSON.stringify(raw)}; `}document.querySelector('${button}').click()`);
  // the page may try up to six tunnels
  let state;
  for (let i = 0; i < 1800 && state !== 'ok' && state !== 'fail'; i++) { await sleep(500); state = await js(`document.querySelector('${box}')?.dataset.state`); }
  console.log(await js(`document.querySelector('#log').textContent`));
  console.log(`[${state}] ${await js(`document.querySelector('${box}').textContent`)}`);
  if (shot) {
    await js(`document.querySelector('${box}').scrollIntoView({ block: 'end' })`);
    writeFileSync(shot, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  }
  code = state === 'ok' ? 0 : 1;
  ws.close();
} finally {
  chrome.kill();
  await once(chrome, 'exit').catch(() => {});
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  server?.close();
}
process.exit(code);
