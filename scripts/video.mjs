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
const tmp = mkdtempSync(join(tmpdir(), 'mixguard-'));
const port = 9397, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const data = JSON.parse(readFileSync('docs/measurements.json'));
const cli = readFileSync('docs/cli-run.txt', 'utf8').trim();
const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const median = (a) => { const s = a.filter((x) => x.ok).map((x) => x.ms).sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2); };

const slide = (title, body) => `<!doctype html><meta charset=utf-8><style>body{margin:0;padding:34px 48px;font:19px/1.45 system-ui;color:#111;background:#fff}h1{font-size:34px;margin:0 0 18px}pre{font:13px/1.5 Menlo,monospace;background:#111;color:#e8e8e8;padding:14px;white-space:pre-wrap;word-break:break-all}table{border-collapse:collapse}td,th{border:1px solid #bbb;padding:6px 14px;text-align:right}td:first-child,th:first-child{text-align:left}</style><h1>${title}</h1>${body}`;
const rows = Object.entries(data.flows).map(([n, f]) => `<tr><td>${esc(n)}</td><td>${median(f.clear)}</td><td>${f.mix[0].ms}</td><td>${f.mix.length > 1 ? median(f.mix.slice(1)) : '-'}</td></tr>`).join('');

const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${tmp}/profile`,
  '--mute-audio', '--disable-gpu', '--no-first-run', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
try {
  let target;
  for (let i = 0; i < 80 && !target; i++) {
    await sleep(250);
    target = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((l) => l.find((t) => t.type === 'page')).catch(() => null);
  }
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

  await show(slide('Mixguard', '<p>Fail-closed RPC privacy for BNB Chain agents and dApps over the Nym mixnet.</p><p>BSC &middot; BSC testnet &middot; opBNB</p><p>BNB Privacy Hackathon, Nym track</p>'));
  await shot('Your RPC provider sees your I P address next to every wallet you look up. Mixguard sends those requests through the Nym mixnet instead, and fails closed.');
  await send('Page.navigate', { url: DEMO }); await sleep(2500);
  await shot('This is the browser demo. It reads a BNB Chain wallet. The page policy leaves the RPC hosts out, so the browser itself cannot call them directly.');
  await js("document.getElementById('leak').click()"); await sleep(1500);
  if (!(await js("document.getElementById('log').textContent")).includes('blocked:')) throw new Error('bypass was not blocked');
  await shot('Trying a direct request on purpose. The browser refuses it.');
  // Exit quality varies; a failed attempt reloads the page for a fresh tunnel (at most 3 tries).
  let log = '', t0;
  for (let attempt = 1; attempt <= 3 && !log.includes('"block"'); attempt++) {
    if (attempt > 1) { await send('Page.navigate', { url: DEMO }); await sleep(2500); }
    await js("document.getElementById('go').click()");
    t0 = Date.now();
    while (Date.now() - t0 < 100_000) { await sleep(2000); log = await js("document.getElementById('log').textContent"); if (log.includes('"block"') || log.includes('failed:')) break; }
    console.log('attempt', attempt, log);
  }
  if (!log.includes('"block"')) throw new Error('mixnet check did not finish');
  console.log('browser check ms', Date.now() - t0);
  await js('window.scrollTo(0,document.body.scrollHeight)');
  await shot('Now the same check through the mixnet. Opening the tunnel takes a while, and we cut that wait here. The answer arrives from the BSC testnet, through a Nym exit.');
  await show(slide('Command line agent', `<p>Recorded output of <code>mixguard status bsc-testnet</code></p><pre>${esc(cli)}</pre>`));
  await shot('For agents there is a command line tool. After the tunnel is up, a guard refuses new clearnet connections in the process, and every attempt is logged.');
  await show(slide('Measured latency (ms)', `<table><tr><th>Flow</th><th>Direct, median</th><th>Mixnet, first</th><th>Mixnet, repeat median</th></tr>${rows}</table><p>One machine, one tunnel, ${Object.values(data.flows)[0].mix.length} mixnet requests per flow. Slow, and we say so.</p><p>Only the Nym API and the entry gateway are reached outside the mixnet.</p>`));
  await shot('The routing report lists every flow and compares latency. The first request to a host is slow, repeats are much faster. This fits monitoring and broadcasting, not trading.');
  await show(slide('Limits', '<ul><li>Hides the network address only. Wallet addresses and transactions stay visible.</li><li>No contract of its own. Transaction relay is unit tested only.</li><li>The Node guard is in-process, not a firewall.</li><li>Unaudited. Built with an AI coding assistant.</li></ul>'));
  await shot('Limits. Mixguard hides your network address only. It is unaudited hackathon software, built with an A I coding assistant.');

  const args = ['-y', '-loglevel', 'error'];
  scenes.forEach((text, i) => {
    execFileSync('say', ['-v', process.env.VOICE || 'Samantha', '-o', `${tmp}/${i}.aiff`, text]);
    args.push('-loop', '1', '-framerate', '10', '-i', `${tmp}/${i}.png`, '-i', `${tmp}/${i}.aiff`);
  });
  const secs = scenes.map((_, i) => Number(execFileSync('afinfo', [`${tmp}/${i}.aiff`]).toString().match(/estimated duration: ([\d.]+)/)[1]) + 1.2);
  const filter = scenes.map((_, i) => `[${2 * i}:v]trim=duration=${secs[i]},format=yuv420p,setpts=PTS-STARTPTS[v${i}];[${2 * i + 1}:a]apad,atrim=duration=${secs[i]},aresample=44100,asetpts=PTS-STARTPTS[a${i}]`).join(';')
    + ';' + scenes.map((_, i) => `[v${i}][a${i}]`).join('') + `concat=n=${scenes.length}:v=1:a=1[v][a]`;
  execFileSync(FFMPEG, [...args, '-filter_complex', filter, '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-preset', 'veryfast', '-c:a', 'aac', '-movflags', '+faststart', out]);
  console.log('wrote', out, Math.round(secs.reduce((a, b) => a + b)), 's');
  ws.close();
} finally {
  chrome.kill();
  await sleep(500);
  rmSync(tmp, { recursive: true, force: true });
}
