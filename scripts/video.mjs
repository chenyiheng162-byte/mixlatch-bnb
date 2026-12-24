// Pitch video: the real web demo in headless Chrome plus slides built from this repo's own run logs,
// narrated with the macOS `say` voice. Nothing is played aloud.
// Usage: (serve web/ on 127.0.0.1:8765) FFMPEG=/path/to/ffmpeg node scripts/video.mjs web/pitch.mp4
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const FFMPEG = process.env.FFMPEG || 'ffmpeg';
const DEMO = process.env.DEMO || 'http://127.0.0.1:8765/';
const out = resolve(process.argv[2] || 'pitch.mp4');
const tmp = mkdtempSync(join(tmpdir(), 'mixlatch-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const data = JSON.parse(readFileSync('docs/measurements.json'));
const cli = readFileSync('docs/cli-run.txt', 'utf8').trim();
// The relay log keeps its original line prefixes; show what was said, not who said it.
const bc = readFileSync('docs/broadcast-run.txt', 'utf8').trim().split('\n').filter((l) => !l.startsWith('$')).map((l) => l.replace(/^\[\w+\] /, '')).join('\n');
const sent = JSON.parse(bc.split('\n').find((l) => l.startsWith('{')));
const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const median = (a) => { const s = a.filter((x) => x.ok).map((x) => x.ms).sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2); };

const slide = (title, body) => `<!doctype html><meta charset=utf-8><style>body{margin:0;padding:34px 48px;font:19px/1.45 system-ui;color:#111;background:#fff}h1{font-size:34px;margin:0 0 18px}pre{font:13px/1.5 Menlo,monospace;background:#111;color:#e8e8e8;padding:14px;white-space:pre-wrap;word-break:break-all}table{border-collapse:collapse}td,th{border:1px solid #bbb;padding:6px 14px;text-align:right}td:first-child,th:first-child{text-align:left}</style><h1>${title}</h1>${body}`;
const rows = Object.entries(data.flows).map(([n, f]) => `<tr><td>${esc(n)}</td><td>${median(f.clear)}</td><td>${f.cold ? f.mix[0].ms : 'host already contacted'}</td><td>${median(f.mix.slice(f.cold ? 1 : 0))}</td></tr>`).join('');

const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${tmp}/profile`,
  '--mute-audio', '--disable-gpu', '--no-first-run', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
try {
  let target;
  for (let i = 0; i < 480 && !target; i++) {
    await sleep(250);
    let port;
    try { port = readFileSync(`${tmp}/profile/DevToolsActivePort`, 'utf8').split('\n')[0]; } catch { continue; }
    target = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((l) => l.find((t) => t.type === 'page')).catch(() => null);
  }
  if (!target) throw new Error('headless Chrome did not start');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0; const wait = new Map();
  ws.onmessage = ({ data: d }) => { const m = JSON.parse(d); if (m.id) { wait.get(m.id)(m); wait.delete(m.id); } };
  const send = (method, params = {}) => new Promise((ok, no) => { wait.set(++id, (m) => (m.error ? no(new Error(m.error.message)) : ok(m.result))); ws.send(JSON.stringify({ id, method, params })); });
  const js = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true })).result.value;
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 960, height: 540, deviceScaleFactor: 2, mobile: false });

  const scenes = [];
  const shot = async (say) => {
    await sleep(400);
    const { data: png } = await send('Page.captureScreenshot', { format: 'png' });
    const i = scenes.length;
    writeFileSync(`${tmp}/${i}.png`, Buffer.from(png, 'base64'));
    if (process.env.FRAMES) writeFileSync(`${process.env.FRAMES}/${i}.png`, Buffer.from(png, 'base64'));
    scenes.push(say);
  };
  const show = async (html) => { await send('Page.navigate', { url: 'data:text/html;charset=utf-8,' + encodeURIComponent(html) }); await sleep(600); };

  await show(slide('Mixlatch', '<p>Fail-closed RPC privacy for BNB Chain agents and dApps over the Nym mixnet.</p><p>BSC &middot; BSC testnet &middot; opBNB</p><p>BNB Privacy Hackathon, Nym track</p>'));
  await shot('Your RPC provider sees your I P address next to every wallet you look up. Mixlatch sends those requests through the Nym mixnet instead, and fails closed.');
  // the bundle is large: wait until it has run before touching the buttons
  const until = async (expression) => { for (let i = 0; i < 240; i++) { if (await js(expression)) return true; await sleep(250); } return false; };
  const openDemo = async () => { await send('Page.navigate', { url: DEMO }); await sleep(500); if (!(await until("!!document.getElementById('go')?.onclick"))) throw new Error('demo script did not load'); };
  await openDemo();
  await shot('This is the browser demo. It reads a BNB Chain wallet. The page policy leaves the RPC hosts out, so the browser itself cannot call them directly.');
  await js("document.getElementById('leak').click()");
  if (!(await until("document.getElementById('bypass').textContent.includes('Blocked:')"))) throw new Error('bypass was not blocked');
  await js("document.getElementById('bypass').scrollIntoView({block:'center'})");
  await shot('Trying a direct request on purpose. The browser refuses it.');
  // Exit quality varies; a failed attempt reloads the page for a fresh tunnel (at most 3 tries).
  const toStatus = () => js("window.scrollTo(0, document.getElementById('status').offsetTop - 90)");
  let state, t0;
  for (let attempt = 1; attempt <= 3 && state !== 'ok'; attempt++) {
    if (attempt > 1) await openDemo();
    await js("document.getElementById('go').click()");
    t0 = Date.now();
    await sleep(4000);
    await toStatus();
    if (attempt === 1) await shot('Now the same check through the mixnet. The page shows what it is doing and how long it has waited.');
    do { await sleep(2000); state = await js("document.getElementById('status').dataset.state"); } while (state !== 'ok' && state !== 'fail' && Date.now() - t0 < 240_000);
    console.log('attempt', attempt, state, await js("document.getElementById('log').textContent"));
  }
  if (state !== 'ok') throw new Error('mixnet check did not finish');
  console.log('browser check ms', Date.now() - t0);
  await toStatus();
  await shot('We cut the wait here. The answer arrives from the BSC testnet, through a Nym exit.');
  await show(slide('Command line agent', `<p>Recorded output of <code>mixlatch status bsc-testnet</code></p><pre>${esc(cli)}</pre>`));
  await shot('For agents there is a command line tool. After the tunnel is up, a guard refuses new clearnet connections in the process, and every attempt is logged.');
  await show(slide('Relay a signed transaction', `<p>Recorded run on BSC testnet: a 0 tBNB transfer, signed offline</p><pre>${esc(bc)}</pre><p>Mined in block ${sent.block}. Node reply ${(sent.sendMs / 1000).toFixed(1)} s, receipt ${(sent.confirmedMs / 1000).toFixed(1)} s after the send started (tunnel setup not included).</p>`));
  await shot('It also relays signed transactions. This one was signed offline, sent through the mixnet, and mined on the BSC testnet.');
  await show(slide('Measured latency (ms)', `<table><tr><th>Flow</th><th>Direct, median</th><th>Mixnet, first</th><th>Mixnet, repeat median</th></tr>${rows}</table><p>One machine, one tunnel, ${Object.values(data.flows)[0].mix.length} mixnet requests per flow. Slow, and we say so.</p><p>Only the Nym API and the entry gateway are reached outside the mixnet.</p>`));
  await shot('The routing report lists every flow and compares latency. The first request to a host is slow, repeats are much faster. This fits monitoring and broadcasting, not trading.');
  await show(slide('Limits', '<ul><li>Hides the network address only. Wallet addresses and transactions stay visible.</li><li>No contract of its own. Relay run on testnet only.</li><li>The Node guard is in-process, not a firewall.</li><li>Unaudited. Built with an AI coding assistant.</li></ul>'));
  await shot('Limits. Mixlatch hides your network address only. It is unaudited hackathon software, built with an A I coding assistant.');

  const args = ['-y', '-loglevel', 'error'];
  scenes.forEach((text, i) => {
    execFileSync('say', ['-v', process.env.VOICE || 'Samantha', '-o', `${tmp}/${i}.aiff`, text]);
    args.push('-loop', '1', '-framerate', '10', '-i', `${tmp}/${i}.png`, '-i', `${tmp}/${i}.aiff`);
  });
  const secs = scenes.map((_, i) => Number(execFileSync('afinfo', [`${tmp}/${i}.aiff`]).toString().match(/estimated duration: ([\d.]+)/)[1]) + 1.2);
  const filter = scenes.map((_, i) => `[${2 * i}:v]trim=duration=${secs[i]},format=yuv420p,setpts=PTS-STARTPTS[v${i}];[${2 * i + 1}:a]apad,atrim=duration=${secs[i]},aresample=44100,asetpts=PTS-STARTPTS[a${i}]`).join(';')
    + ';' + scenes.map((_, i) => `[v${i}][a${i}]`).join('') + `concat=n=${scenes.length}:v=1:a=1[v][a]`;
  execFileSync(FFMPEG, [...args, '-filter_complex', filter, '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-preset', 'veryfast', '-c:a', 'aac', '-movflags', '+faststart', out]);
  if (secs.reduce((a, b) => a + b) > 90) throw new Error('video is longer than 90 s');
  console.log('wrote', out, Math.round(secs.reduce((a, b) => a + b)), 's');
  ws.close();
} finally {
  chrome.kill();
  await sleep(500);
  rmSync(tmp, { recursive: true, force: true, maxRetries: 10 });
}
