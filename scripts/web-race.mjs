// Compares two copies of the web demo: does "Check through mixnet" get an answer, and how soon.
//   node scripts/web-race.mjs run <old web dir> <new web dir> <pairs> <out.json>
//   node scripts/web-race.mjs summary <file.json>...
// Each visit is a fresh headless Chrome, muted, on a loopback server. Old and new take turns, and the
// order swaps with every pair, so both meet the same network. Reads only; no key, no transaction.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { loadavg, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const LIMIT_MS = 15 * 60_000; // longer than either page needs to give up by itself
const RPC = 'https://bsc-testnet-dataseed.bnbchain.org';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function serve(dir) {
  const server = createServer((req, res) => {
    const path = req.url === '/' ? '/index.html' : req.url;
    let body;
    try { if (/^\/(\w+\.html|dist\/\w+\.js)$/.test(path)) body = readFileSync(join(dir, path)); } catch { /* 404 */ }
    if (!body) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': path.endsWith('.js') ? 'text/javascript' : 'text/html', 'cache-control': 'max-age=600' }).end(body);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { url: `http://127.0.0.1:${server.address().port}/`, close: () => server.close() };
}

async function visit(page, url) {
  const tmp = mkdtempSync(join(tmpdir(), 'mixlatch-race-'));
  const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${tmp}`,
    '--mute-audio', '--disable-gpu', '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  const exited = once(chrome, 'exit').catch(() => {});
  const base = { page, at: new Date().toISOString() };
  try {
    let target;
    for (let i = 0; i < 240 && !target; i++) {
      await sleep(250);
      try {
        const port = readFileSync(join(tmp, 'DevToolsActivePort'), 'utf8').split('\n')[0];
        target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
      } catch { /* not up yet */ }
    }
    if (!target) throw new Error('headless Chrome did not start');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await once(ws, 'open');
    let id = 0;
    const wait = new Map();
    ws.onmessage = ({ data }) => { const m = JSON.parse(data); wait.get(m.id)?.(m); wait.delete(m.id); };
    const send = (method, params = {}) => new Promise((r) => { wait.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
    // undefined while the page is between two loads
    const js = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.result?.value;
    await send('Page.navigate', { url });
    let ready = false;
    for (let i = 0; i < 240 && !ready; i++) { await sleep(250); ready = await js(`document.querySelector('#go')?.disabled === false`); }
    if (!ready) throw new Error('the page did not get ready');
    const started = Date.now();
    await js(`document.querySelector('#go').click()`);
    let s;
    while (Date.now() - started < LIMIT_MS && s?.state !== 'ok' && s?.state !== 'fail') {
      await sleep(500);
      s = await js(`({ state: document.querySelector('#status')?.dataset.state, text: document.querySelector('#status')?.textContent, log: document.querySelector('#log')?.textContent })`) ?? s;
    }
    const seconds = Math.round((Date.now() - started) / 1000);
    // the browser must still refuse a direct request, from the page and from every tunnel frame
    const direct = await js(`Promise.all([window, ...[...document.querySelectorAll('iframe')].map((f) => f.contentWindow)]
      .map((w) => w.fetch(${JSON.stringify(RPC)}, { method: 'POST', body: '{}', mode: 'no-cors' }).then(() => 'LEAK', () => 'refused')))`);
    ws.close();
    return { ...base, outcome: s?.state === 'ok' ? 'ok' : 'fail', seconds, direct, load: Number(loadavg()[0].toFixed(1)), text: s?.text, log: s?.log?.split('\n') };
  } catch (e) {
    return { ...base, outcome: 'check broke', error: e.message, load: Number(loadavg()[0].toFixed(1)) }; // our tooling, not the page
  } finally {
    chrome.kill();
    await exited;
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
}

// Set before any run on clean machines. Those had already shown the old page answering 20 of 20 visits,
// most in 11 to 22 s, but three in 82 to 141 s behind an exit that had gone silent. A second tunnel
// can only help with such visits, so that is where an improvement has to show. And it has to come from
// the extra tunnels: if the first one won every visit, a difference is chance.
export const RULE = { visits: 18, slowS: 60, fewerSlow: 2, medianSlackS: 2 };
// A visit without an answer counts as an endless wait, so giving up early cannot look fast.
export function summarize(results) {
  const side = (page) => {
    const counted = results.filter((r) => r.page === page && r.outcome !== 'check broke');
    const waits = counted.map((r) => (r.outcome === 'ok' ? r.seconds : Infinity)).sort((a, b) => a - b);
    const mid = waits.length / 2;
    return {
      page, counted: waits.length, broke: results.filter((r) => r.page === page).length - waits.length,
      ok: waits.filter(Number.isFinite).length,
      median: waits.length ? (waits[Math.ceil(mid) - 1] + waits[Math.floor(mid)]) / 2 : Infinity,
      slow: waits.filter((s) => s > RULE.slowS).length, slowest: waits.at(-1) ?? Infinity,
      rescued: counted.filter((r) => r.outcome === 'ok' && r.log?.some((l) => /^tunnel ([2-9]|\d{2,}): answered first/.test(l))).length,
      failedAfter: counted.filter((r) => r.outcome !== 'ok').map((r) => r.seconds).sort((a, b) => a - b),
      leaks: counted.filter((r) => !r.direct?.length || r.direct.some((d) => d !== 'refused')).length,
    };
  };
  const [before, now] = [side('old'), side('new')];
  const rate = (s) => s.ok / s.counted;
  const no = [];
  if (Math.min(before.counted, now.counted) < RULE.visits) no.push(`fewer than ${RULE.visits} visits counted on a side`);
  if (now.leaks) no.push(`${now.leaks} visits where a direct request was not refused`);
  if (!(rate(now) >= rate(before))) no.push('the new page got an answer less often');
  if (!(now.median < Infinity && now.median <= before.median + RULE.medianSlackS)) no.push(`the median wait is more than ${RULE.medianSlackS} s longer, or endless`);
  if (!(now.slow / now.counted <= (before.slow - RULE.fewerSlow) / before.counted)) no.push(`not at least ${RULE.fewerSlow} fewer visits over ${RULE.slowS} s or without an answer`);
  if (!now.rescued) no.push('no visit to the new page was answered by a tunnel after the first');
  return { before, now, no };
}

function print(results) {
  const { before, now, no } = summarize(results);
  const time = (n) => (Number.isFinite(n) ? `${n} s` : 'none, half or more got no answer');
  console.log(`| Page | Visits counted | Got an answer | Median wait, a failed visit counting as endless | Over ${RULE.slowS} s or no answer | Slowest | Answered by a later tunnel | Failed visits gave up after | Direct request not refused | Check broke |\n|---|---|---|---|---|---|---|---|---|---|`);
  for (const s of [before, now]) console.log(`| ${s.page} | ${s.counted} | ${s.ok} (${s.counted ? Math.round((100 * s.ok) / s.counted) : 0}%) | ${time(s.median)} | ${s.slow} | ${Number.isFinite(s.slowest) ? `${s.slowest} s` : 'no answer'} | ${s.page === 'new' ? s.rescued : 'not comparable'} | ${s.failedAfter.join(', ') || '-'}${s.failedAfter.length ? ' s' : ''} | ${s.leaks} | ${s.broke} |`);
  console.log(`\nRule set before the run: ${no.length ? `not met (${no.join('; ')})` : 'met'}. With about 20 visits a side, a small difference can be chance.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [mode, ...args] = process.argv.slice(2);
  if (mode === 'summary' && args.length) print(args.flatMap((f) => JSON.parse(readFileSync(f, 'utf8')).results));
  else if (mode === 'run' && args.length === 4 && Number(args[2]) >= 1) {
    const [oldDir, newDir, pairs, out] = args;
    const sites = { old: await serve(oldDir), new: await serve(newDir) };
    const results = [];
    for (let i = 0; i < Number(pairs); i++) {
      for (const page of i % 2 ? ['new', 'old'] : ['old', 'new']) {
        results.push(await visit(page, sites[page].url));
        console.log(JSON.stringify({ ...results.at(-1), log: undefined }));
        writeFileSync(out, `${JSON.stringify({ results }, null, 2)}\n`); // after every visit, so a cut-off run still counts
      }
    }
    sites.old.close(); sites.new.close();
    print(results);
  } else { console.error('usage: web-race.mjs run <old web dir> <new web dir> <pairs> <out.json> | summary <file.json>...'); process.exit(2); }
}
