// Pitch video, captions only and no audio track: the published web demo in headless Chrome, a
// replay of a mined testnet transaction, recorded logs and the latency summary of this repo.
//   node scripts/video.mjs capture <dir>             drives the live page, frames into <dir>
//   FFMPEG=/path/to/ffmpeg node scripts/video.mjs compose <dir> web/pitch.mp4
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const [phase, dirArg, outArg] = process.argv.slice(2);
if (!['capture', 'compose'].includes(phase) || !dirArg) { console.error('usage: video.mjs capture <dir> | compose <dir> <out.mp4>'); process.exit(2); }
const RAW = resolve(dirArg);
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const DEMO = process.env.DEMO || 'https://chenyiheng162-byte.github.io/mixlatch-bnb/';
const FFMPEG = process.env.FFMPEG || 'ffmpeg';
// A mined zero-value self-transfer on BSC testnet, first relayed from the same page served locally (docs/web-relay-run.txt).
const HASH = '0xc2f0ec830e3a4af047bb1bd261af6fc1d4c409559c4346d741c3fff39c6f0746';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(RAW, { recursive: true });

const tmp = mkdtempSync(join(tmpdir(), 'mixlatch-video-'));
const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${tmp}/profile`,
  '--mute-audio', '--disable-gpu', '--no-first-run', '--hide-scrollbars', '--allow-file-access-from-files', 'about:blank'], { stdio: 'ignore' });
console.log('node pid', process.pid, 'chrome pid', chrome.pid);
const watchdog = setTimeout(() => { chrome.kill('SIGKILL'); process.exit(9); }, 900_000);
try {
  let target;
  for (let i = 0; i < 480 && !target; i++) {
    await sleep(250);
    try {
      const port = readFileSync(`${tmp}/profile/DevToolsActivePort`, 'utf8').split('\n')[0];
      target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
    } catch { /* not up yet */ }
  }
  if (!target) throw new Error('headless Chrome did not start');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0; const wait = new Map();
  ws.onmessage = ({ data }) => { const m = JSON.parse(data); if (m.id) { wait.get(m.id)(m); wait.delete(m.id); } };
  const send = (method, params = {}) => new Promise((ok, no) => { wait.set(++id, (m) => (m.error ? no(new Error(m.error.message)) : ok(m.result))); ws.send(JSON.stringify({ id, method, params })); });
  const js = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true })).result.value;
  const png = async () => Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
  await send('Page.enable');
  await (phase === 'capture' ? capture() : compose());
  ws.close();

  async function capture() {
    // Our own address, used only to check that it never appears in a frame. Never printed or saved.
    const own = (await (await fetch('https://api.ipify.org?format=json', { signal: AbortSignal.timeout(30_000) })).json()).ip;
    const res = await fetch('https://bsc-testnet-dataseed.bnbchain.org', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getRawTransactionByHash', params: [HASH] }), signal: AbortSignal.timeout(30_000) });
    const raw = (await res.json()).result;
    if (!/^0x[0-9a-f]+$/.test(raw)) throw new Error('could not fetch the signed bytes');
    await send('Emulation.setDeviceMetricsOverride', { width: 800, height: 450, deviceScaleFactor: 1.6, mobile: false });
    // mask the directly seen address before it can be painted
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `new MutationObserver(() => { const e = document.getElementById('source'); if (e && /Seen directly: [0-9a-f]/.test(e.textContent)) e.textContent = e.textContent.replace(/(Seen directly: )[0-9a-f.:]+/, '$1\\u2588\\u2588\\u2588.\\u2588\\u2588\\u2588.\\u2588\\u2588\\u2588.\\u2588\\u2588\\u2588'); }).observe(document, { subtree: true, childList: true, characterData: true });` });
    let n = 0;
    const shot = async (name) => {
      const text = (await js('document.body?.innerText')) ?? '';
      if (text.includes(own) || /Seen directly: \d/.test(text)) throw new Error('own address visible; abort');
      const file = `${String(n++).padStart(3, '0')}-${name}.png`;
      writeFileSync(join(RAW, file), await png());
      return file;
    };
    const to = (sel, off) => js(`document.querySelector('${sel}') && window.scrollTo(0, document.querySelector('${sel}').getBoundingClientRect().top + scrollY - ${off})`);
    await send('Page.navigate', { url: DEMO });
    for (let i = 0; i < 480 && !(await js("!!document.getElementById('send')?.onclick").catch(() => false)); i++) await sleep(250);
    const meta = { at: new Date().toISOString() };
    meta.home = await shot('home');
    // press a button and keep a frame about every second, across the page's own reloads
    const run = async (button, box, sel, off) => {
      await js(`document.getElementById('${button}').click()`);
      const t0 = Date.now(); const frames = [];
      let state;
      while (Date.now() - t0 < 600_000) {
        await sleep(700);
        try {
          await to(sel, off);
          state = await js(`document.getElementById('${box}')?.dataset.state`);
          if (state === 'ok' || state === 'fail') break;
          frames.push({ file: await shot(button), at: (Date.now() - t0) / 1000 });
        } catch (e) { if (/own address/.test(e.message)) throw e; /* page is reloading */ }
      }
      const secs = (Date.now() - t0) / 1000;
      await sleep(400); await to(sel, off);
      const log = await js("document.getElementById('log').textContent");
      console.log(button, state, secs, (log.match(/reloading the page/g) ?? []).length, 'reloads so far');
      if (state !== 'ok') throw new Error(`${button} ended with ${state}: ${await js(`document.getElementById('${box}').textContent`)}`);
      return { frames, secs, done: await shot(`${button}-done`), reloads: (log.match(/reloading the page/g) ?? []).length };
    };
    meta.check = await run('go', 'status', '.buttons', 12);
    await js("document.getElementById('leak').click()");
    for (let i = 0; i < 40 && (await js("document.getElementById('bypass').hidden")); i++) await sleep(250);
    await to('.buttons', 12); meta.leak = await shot('leak');
    meta.ip = await run('ip', 'source', '#status', 12);
    await js(`document.getElementById('raw').value = ${JSON.stringify(raw)}`);
    await to('#raw', 50); meta.paste = await shot('paste');
    meta.relay = await run('send', 'relay', '#raw', 50);
    meta.relayText = await js("document.getElementById('relay').textContent");
    if (!meta.relayText.includes(HASH)) throw new Error('relay result does not show the expected hash');
    await to('#log', 40); meta.log = await shot('log');
    writeFileSync(join(RAW, 'meta.json'), JSON.stringify(meta, null, 1));
  }

  async function compose() {
    if (!outArg) throw new Error('give an output file');
    const out = resolve(outArg);
    const m = JSON.parse(readFileSync(join(RAW, 'meta.json')));
    const work = join(tmp, 'w'); mkdirSync(work);
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
    const entries = [];
    const add = async (html, secs, caption, badge = '', ribbon = '') => {
      const i = entries.length;
      writeFileSync(join(work, 'f.html'), `<!doctype html><meta charset=utf-8><style>html,body{margin:0;width:1280px;height:800px;overflow:hidden;background:#fff;font-family:system-ui;color:#16181d}</style>${html}`
        + `<div style="position:absolute;left:0;top:720px;width:1280px;height:80px;background:#101216;color:#fff;font-size:27px;line-height:1.3;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center"><div>${esc(caption)}</div>${badge && `<div style="color:#ffc857;font-weight:700;font-size:22px">${esc(badge)}</div>`}</div>`
        + (ribbon && `<div style="position:absolute;left:0;top:0;width:1280px;background:#6b21a8;color:#fff;font:bold 20px system-ui;text-align:center;padding:6px 0">${esc(ribbon)}</div>`));
      await send('Page.navigate', { url: `file://${work}/f.html?${i}` });
      for (let k = 0; k < 100; k++) { await sleep(50); if (await js(`location.search === '?${i}' && document.readyState === 'complete' && [...document.images].every((x) => x.complete && x.naturalWidth)`)) break; }
      await sleep(100);
      const file = join(work, `${String(i).padStart(3, '0')}.png`);
      writeFileSync(file, await png());
      entries.push({ file, secs, caption });
    };
    const page = (f) => `<img src="file://${join(RAW, f)}" style="position:absolute;left:0;top:0;width:1280px;height:720px">`;
    // the first seconds of a wait at real speed, then a jump to the result with the removed time on screen
    const waiting = async (r, keep, waitCaption, doneCaption, doneSecs, ribbon = '') => {
      const head = r.frames.filter((f) => f.at <= keep);
      let shown = 0;
      for (const [k, f] of head.entries()) {
        const secs = Math.min(1.5, Math.max(0.6, (head[k + 1]?.at ?? f.at + 1) - f.at));
        shown = f.at + secs;
        await add(page(f.file), secs, waitCaption, '', ribbon);
      }
      const cut = Math.round(r.secs - shown);
      await add(page(r.done), doneSecs, doneCaption, cut > 0 ? `CUT: ${cut} s of waiting removed` : '', ribbon);
    };
    const REPLAY = 'REPLAY: this transaction is already mined. Nothing new is added to the chain.';
    const term = (title, body, size = 21) => `<div style="position:absolute;left:0;top:0;width:1280px;height:720px;background:#0d1117;color:#e6edf3;box-sizing:border-box;padding:26px 44px;font:${size}px/1.55 Menlo,monospace"><div style="color:#9aa4b2;margin-bottom:16px;font-size:19px">${esc(title)}</div>${body}</div>`;
    const lines = (a) => `<div style="white-space:pre-wrap;overflow-wrap:anywhere">${a.map(esc).join('\n')}</div>`;
    const table = (rows) => `<table style="border-collapse:collapse;font:inherit;width:100%">${rows.map((r, i) => `<tr>${r.map((c, j) => `<td style="border-bottom:1px solid #30363d;padding:9px 8px;text-align:${j ? 'right' : 'left'};${i ? '' : 'color:#7ee787'}">${esc(c)}</td>`).join('')}</tr>`).join('')}</table>`;

    await add(page(m.home), 3.5, 'Your RPC provider sees your IP next to every wallet you look up.');
    await add(page(m.home), 3.5, 'Mixlatch sends those requests through the Nym mixnet, or not at all.');
    await waiting(m.check, 4, 'Live page: check a BSC testnet wallet through the Nym mixnet.', 'The balance comes back through a Nym exit.', 4.5);
    await add(page(m.leak), 5, 'A direct request, on purpose: the browser refuses it.');
    await waiting(m.ip, 3, 'Compare source IP: one direct request, then one through the mixnet.', 'The server sees a different address. Ours is masked.', 5.5);
    await add(page(m.paste), 5, 'Paste a signed testnet transaction. No private key.', '', REPLAY);
    await waiting(m.relay, 3, 'Relaying through the mixnet, then waiting for the block.', 'Replay: the node answers through the mixnet, block 150357996.', 5.5, REPLAY);

    const runs = readFileSync('docs/web-relay-run.txt', 'utf8').split('\n## ');
    const sent = runs.find((s) => s.startsWith('New transaction')).split('\n');
    await add(term('Recorded log of the real send, page served locally (docs/web-relay-run.txt)', lines([...sent.slice(1).filter((l) => /^(opening|tunnel|eth_|\[ok\])/.test(l)).map((l) => l.replace(/ \(this link opens.*$/, ''))]), 24), 6,
      'The real send, earlier, same page served locally: mined in 27 s.');
    const switched = runs.find((s) => s.startsWith('Run 5')).split('\n').slice(1).filter((l) => /^(opening|tunnel|relay failed|reloading|eth_|\[ok\])/.test(l)).map((l) => l.replace(/ \(this link opens.*$/, ''));
    await add(term('Recorded log of an earlier replay, Run 5 in docs/web-relay-run.txt', lines(switched), 21), 8,
      'If a tunnel fails, the page opens a new one, up to three. This took 251 s.');

    const report = execFileSync(process.execPath, ['scripts/latency-summary.mjs'], { encoding: 'utf8' }).split('\n');
    const cells = (l) => l.split('|').slice(1, -1).map((s) => s.trim());
    const block = (start) => { const i = report.findIndex((l) => l.startsWith(start)); const rows = []; for (let k = i; report[k]?.startsWith('|'); k++) if (!report[k].startsWith('|---')) rows.push(cells(report[k])); return rows; };
    const rounds = block('| Round');
    const up = rounds.slice(1).filter((r) => r[4] !== '-');
    const summary = report[0];
    const cmd = '$ node scripts/latency-summary.mjs   (real output; tables joined, some rows and columns left out)';
    // the per-tunnel medians, keyed by exit address
    const per = block(`| Flow | ${up[0][2]} `);
    const median = (flow, ip) => per.find((r) => r[0].startsWith(flow))[per[0].findIndex((h) => h.startsWith(`${ip} `))];
    await add(term(cmd, `<div style="margin-bottom:14px">${esc(summary.split('. ')[0])}.</div>${table([['Exit address', 'Setup ms', 'Balance, median ms', 'Receipt, median ms', 'ok / tried'],
      ...up.map((r) => [r[2], r[4], median('BSC testnet eth_call', r[2]), median('BSC testnet eth_getTransactionReceipt', r[2]), r[5].split(' / ').slice(0, 2).join(' / ')])])}<div style="margin-top:18px;color:#ffa657">The other ${rounds.length - 1 - up.length} tunnels never opened (timed out).</div>`), 8,
      'Latency through six tunnels with six different exits, BSC testnet.');
    const flows = block('| Flow | Host');
    await add(term(cmd, table([['Request', 'Direct median ms', 'Mixnet median ms', 'Mixnet p95 ms', 'Mixnet ok'], ...flows.slice(1).map((r) => [r[0].replace(/ \(.*\)$/, ''), r[2], r[3], r[4], r[5].replace(/ .*/, '')])]), 20), 8,
      'Median 1.3 to 3.0 s against 0.2 s direct. Slow, with a long tail.');

    const li = ['Hides your network address only. The RPC node and the chain still see wallets and transactions.',
      'Some exits fail: 8 of 14 tunnels in these runs did not open. Not for trading.',
      'The four takes just before this one failed after three tunnels each.',
      'Latency: one busy machine with a commercial VPN, one day.',
      'Relay run on BSC testnet only. No contract of its own.',
      'Unaudited hackathon software, built with an AI coding assistant.'];
    await add(`<div style="position:absolute;left:0;top:0;width:1280px;height:720px;box-sizing:border-box;padding:56px 90px;font-size:27px;line-height:1.45"><div style="font-size:54px;font-weight:700">Mixlatch: limits</div><ul style="padding-left:30px">${li.map((l) => `<li style="margin:11px 0">${esc(l)}</li>`).join('')}</ul><div style="font:22px/1.7 Menlo,monospace;margin-top:26px">chenyiheng162-byte.github.io/mixlatch-bnb<br>github.com/chenyiheng162-byte/mixlatch-bnb</div></div>`, 9,
      'What it does not do, stated plainly.');

    const list = entries.map((e) => `file '${e.file}'\nduration ${e.secs.toFixed(3)}\n`).join('') + `file '${entries.at(-1).file}'\n`;
    writeFileSync(join(work, 'list.txt'), list);
    const total = entries.reduce((a, e) => a + e.secs, 0);
    if (total < 60 || total > 85) console.log('WARNING: length outside 60 to 85 s');
    execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', join(work, 'list.txt'), '-vf', 'fps=10,format=yuv420p', '-t', total.toFixed(2), '-an',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-threads', '2', '-movflags', '+faststart', out]);
    console.log('wrote', out, total.toFixed(1), 's', entries.length, 'stills');
  }
} finally {
  clearTimeout(watchdog);
  chrome.kill('SIGKILL');
  await once(chrome, 'exit').catch(() => {});
  rmSync(tmp, { recursive: true, force: true, maxRetries: 10 });
}
