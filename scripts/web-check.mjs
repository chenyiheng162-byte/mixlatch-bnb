// Visits the web demo several times in a fresh headless Chrome, muted, presses "Check through mixnet"
// and records how long an answer took, or how it failed. Reads only; no key, no transaction.
//   node scripts/web-check.mjs [visits] [out.json]
// DEMO=<url> picks another copy of the page; the default is the published one.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { loadavg, tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const url = process.env.DEMO || 'https://chenyiheng162-byte.github.io/mixlatch-bnb/';
const visits = Number(process.argv[2] ?? 1);
const out = process.argv[3];
if (!Number.isInteger(visits) || visits < 1) { console.error('usage: web-check.mjs [visits] [out.json]'); process.exit(2); }
const LIMIT_MS = 15 * 60_000; // longer than the page needs to give up by itself
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function visit() {
  const tmp = mkdtempSync(join(tmpdir(), 'mixlatch-check-'));
  const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${tmp}`,
    '--mute-audio', '--disable-gpu', '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  const exited = once(chrome, 'exit').catch(() => {});
  const at = new Date().toISOString();
  try {
    let target;
    for (let i = 0; i < 240 && !target; i++) {
      await sleep(250);
      let port;
      try { port = readFileSync(join(tmp, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch { continue; }
      target = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((l) => l.find((t) => t.type === 'page')).catch(() => null);
    }
    if (!target) throw new Error('headless Chrome did not start');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await once(ws, 'open');
    let id = 0;
    const wait = new Map();
    ws.onmessage = ({ data }) => { const m = JSON.parse(data); wait.get(m.id)?.(m); wait.delete(m.id); };
    const send = (method, params = {}) => new Promise((r) => { wait.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
    // undefined while the page is between two loads
    const js = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true })).result?.result?.value;
    await send('Page.navigate', { url });
    let ready = false;
    for (let i = 0; i < 240 && !ready; i++) { await sleep(500); ready = await js(`document.querySelector('#go')?.disabled === false`); }
    if (!ready) throw new Error('the page did not get ready');
    const started = Date.now();
    await js(`document.querySelector('#go').click()`);
    let s;
    const steps = []; // seconds after the click at which a tunnel was started or became ready
    while (Date.now() - started < LIMIT_MS) {
      await sleep(500);
      s = await js(`({ state: document.querySelector('#status')?.dataset.state, text: document.querySelector('#status')?.textContent, log: document.querySelector('#log')?.textContent })`) ?? s;
      const marks = s?.log?.match(/^(opening mixnet tunnel|tunnel ready|tunnel \d+: open(ing)?$)/gm) ?? [];
      while (steps.length < marks.length) steps.push([marks[steps.length], Math.round((Date.now() - started) / 1000)]);
      if (s?.state === 'ok' || s?.state === 'fail') break;
    }
    const log = s?.log ?? '';
    return {
      at, outcome: s?.state === 'ok' || s?.state === 'fail' ? s.state : 'no result in time',
      seconds: Math.round((Date.now() - started) / 1000),
      tunnelsTried: log.match(/^(opening mixnet tunnel|tunnel \d+: opening$)/gm)?.length ?? 0,
      tunnelsReady: log.match(/^(tunnel ready|tunnel \d+: open$)/gm)?.length ?? 0,
      steps,
      requests: [...log.matchAll(/^(?:tunnel \d+: )?(\w+) -> (\S+) via mixnet: (.*) \((\d+) ms\)$/gm)].map(([, method, host, result, ms]) => ({ method, host, result, ms: Number(ms) })),
      load: Number(loadavg()[0].toFixed(1)), text: s?.text,
    };
  } catch (e) {
    return { at, outcome: 'check broke', error: e.message, load: Number(loadavg()[0].toFixed(1)) }; // our tooling, not the page
  } finally {
    chrome.kill();
    await exited;
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
}

const results = [];
for (let i = 0; i < visits; i++) {
  results.push(await visit());
  console.log(JSON.stringify(results.at(-1)));
  if (out) writeFileSync(out, JSON.stringify({ url, results }, null, 2) + '\n'); // after every visit, so a cut-off run still counts
}
const count = (o) => results.filter((r) => r.outcome === o).length;
const times = results.filter((r) => r.outcome === 'ok').map((r) => r.seconds).sort((a, b) => a - b);
console.log(`${url}: ${count('ok')} of ${visits - count('check broke')} visits got an answer${times.length ? `, in ${times.join(', ')} s` : ''}; ${count('check broke')} not counted because the check itself broke.`);
