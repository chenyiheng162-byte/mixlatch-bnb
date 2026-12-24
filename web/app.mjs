import { getAddress } from 'viem';
import { openMixnet } from '../src/mixnet.mjs';
import { createMixRpc, MixRouteError } from '../src/transport.mjs';
import { CHAINS, broadcast, checkTestnetTx, waitForReceipt, walletStatus } from '../src/bnb.mjs';

const $ = (id) => document.getElementById(id);
let lines = [];
const log = (s) => { lines.push(s); $('log').textContent = lines.join('\n'); };
const show = (id, state, text) => { const el = $(id); el.hidden = false; el.dataset.state = state; el.textContent = text; };
// Tunnels that opened took 8 to 28 s in the routing report and up to 52 s in a browser on a busy
// machine; one that will not open can take over two minutes to say so. Stop waiting before that.
const OPEN_MS = 75_000;
let tunnel;
const openTunnel = () => {
  if (!tunnel) {
    log('opening mixnet tunnel…');
    // forget the tunnel only if opening it failed: a second setup on a live tunnel is rejected
    tunnel = openMixnet().then((t) => { log('tunnel ready'); return t; }, (e) => { tunnel = undefined; throw e; });
  }
  let timer;
  const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error(`the tunnel did not open within ${OPEN_MS / 1000} s`)), OPEN_MS); });
  return Promise.race([tunnel, late]).finally(() => clearTimeout(timer));
};
// one tunnel, one action at a time
const busy = (on) => { $('go').disabled = on; $('ip').disabled = on; $('send').disabled = on; };

// A page can open only one tunnel. When it fails, the action moves on to a new one by reloading
// the page, up to MAX_TUNNELS in all. The state for that stays in this tab and is read once.
const MAX_TUNNELS = 5;
const RESUME = 'mixlatch-resume';
const label = (run) => (run > 1 ? `Tunnel ${run} of ${MAX_TUNNELS}: ` : '');
const reason = (e) => String(e?.message ?? e).replace(/[\s.;]+$/, '');
function nextTunnel(action, run, state) {
  if (run >= MAX_TUNNELS || !navigator.onLine) return false;
  log(`reloading the page for tunnel ${run + 1} of ${MAX_TUNNELS}; nothing was sent in clear`);
  try { sessionStorage.setItem(RESUME, JSON.stringify({ action, run: run + 1, lines, ...state })); }
  catch { return false; } // no session storage: report the failure instead
  location.reload();
  return true;
}

$('go').onclick = () => check();
$('send').onclick = () => relay();
$('ip').onclick = () => compare();

async function check({ run = 1, started = Date.now() } = {}) {
  const chain = $('chain').value;
  $('result').hidden = true;
  let who;
  try { who = getAddress($('addr').value.trim()); }
  catch { return show('status', 'fail', 'That is not a valid address. Nothing was sent.'); }

  busy(true);
  const elapsed = () => `${Math.round((Date.now() - started) / 1000)} s`;
  let step = 'Connecting to the mixnet';
  const tick = () => show('status', 'busy', `${label(run)}${step}… ${elapsed()} elapsed`);
  tick();
  const timer = setInterval(tick, 500);
  let connected = false;
  let leaving = false;
  try {
    const net = await openTunnel();
    connected = true;
    step = 'Tunnel ready, asking the RPC node through it';
    tick();
    const rpc = rpcFor(chain, net, 1, undefined, run - 1); // no answer: a new tunnel and the other node, not a silent exit again
    const s = await walletStatus(rpc, chain, who);
    log(JSON.stringify(s, null, 2));
    const rows = [['Network', `${chain} (chain id ${s.chainId})`], ['Block', s.block], [chain === 'bsc-testnet' ? 'tBNB' : 'BNB', s.native], ...Object.entries(s.tokens), ['Address', s.address]];
    $('result').replaceChildren(...rows.flatMap(([k, v]) => [['dt', k], ['dd', v]].map(([tag, text]) => Object.assign(document.createElement(tag), { textContent: String(text) }))));
    $('result').hidden = false;
    show('status', 'ok', `Success in ${elapsed()}, through the mixnet.`);
  } catch (e) {
    log(`failed: ${e.message ?? e}`);
    // an answer from the node is final; anything else is the tunnel's fault
    if (!connected || e instanceof MixRouteError) leaving = nextTunnel('check', run, { started, chain, who });
    if (leaving) return;
    show('status', 'fail', `Failed after ${elapsed()}: ${reason(e)}. Nothing was sent in clear. ${connected ? 'Try again, or reload the page for a new tunnel.' : 'Reload the page to try a new tunnel.'}`);
  } finally {
    clearInterval(timer);
    if (!leaving) busy(false);
  }
}

const rpcFor = (chain, net, attempts, seen, skip = 0) => createMixRpc({
  endpoints: CHAINS[chain].endpoints.map((_, i, all) => all[(i + skip) % all.length]), fetch: net.fetch, attempts,
  onAttempt: (a) => { log(`${a.method} -> ${new URL(a.url).host} via mixnet: ${a.ok ? 'answered' : a.error} (${a.ms} ms)`); seen?.(a); },
});

// Relays a transaction the visitor signed elsewhere. BSC testnet only, whatever the network
// menu says; it is checked before a tunnel is opened and the page never sees a key.
// Sending the same bytes again through the next tunnel is safe: a nonce is used only once.
async function relay({ run = 1, started = Date.now(), unsure = false } = {}) {
  let tx;
  try { tx = checkTestnetTx($('raw').value); }
  catch (e) {
    if (/private key/.test(e.message)) $('raw').value = '';
    return show('relay', 'fail', `Refused: ${e.message}.`);
  }
  busy(true);
  const elapsed = () => `${Math.round((Date.now() - started) / 1000)} s`;
  let step = 'Connecting to the mixnet';
  const tick = () => show('relay', 'busy', `${label(run)}${step}… ${elapsed()} elapsed`);
  tick();
  const timer = setInterval(tick, 500);
  let connected = false;
  let leaving = false;
  const link = () => $('relay').append(
    Object.assign(document.createElement('a'), { href: `https://testnet.bscscan.com/tx/${tx.hash}`, textContent: tx.hash, rel: 'noreferrer', target: '_blank' }),
    ' (this link opens over your normal connection, so the explorer sees your IP address)');
  try {
    const net = await openTunnel();
    connected = true;
    step = 'Tunnel ready, relaying';
    // an attempt that got no answer may still have reached the node
    const rpc = rpcFor('bsc-testnet', net, 2, (a) => { if (!a.ok && a.method === 'eth_sendRawTransaction') unsure = true; });
    await broadcast(rpc, tx.raw);
    unsure = true;
    step = 'Accepted by the node, waiting for a block';
    const r = await waitForReceipt(rpc, tx.hash);
    log(JSON.stringify(r, null, 2));
    show('relay', r.success ? 'ok' : 'fail', `${r.success ? 'Mined' : 'Mined but reverted'} in block ${r.block}, relayed through the mixnet in ${elapsed()}. `);
    link();
  } catch (e) {
    log(`relay failed: ${e?.message ?? e}`);
    if (connected && e instanceof MixRouteError) unsure = true;
    if (!connected || e instanceof MixRouteError) leaving = nextTunnel('relay', run, { started, unsure, raw: tx.raw });
    if (leaving) return;
    if (unsure) {
      show('relay', 'fail', `Not confirmed after ${elapsed()}: ${reason(e)}. It may still have been sent; relaying the same bytes again cannot pay twice. `);
      link();
    } else if (connected) show('relay', 'fail', `The node refused it: ${reason(e)}.`);
    else show('relay', 'fail', `Failed after ${elapsed()}: ${reason(e)}. Nothing was sent. Reload the page to try a new tunnel.`);
  } finally {
    clearInterval(timer);
    if (!leaving) busy(false);
  }
}

$('leak').onclick = async () => {
  const url = CHAINS[$('chain').value].endpoints[0];
  try {
    await fetch(url, { method: 'POST', body: '{}' });
    log(`LEAK: a direct request to ${url} got through`);
    show('bypass', 'fail', `LEAK: a direct request to ${new URL(url).host} got through.`);
  } catch {
    log(`blocked: the browser refused a direct request to ${url} (Content-Security-Policy)`);
    show('bypass', 'ok', `Blocked: the browser refused a direct request to ${new URL(url).host} (Content-Security-Policy).`);
  }
};

// The same echo service asked twice: directly (a deliberate clearnet request, the only one
// this page makes outside the Nym network) and through the tunnel.
const ECHO = 'https://api.ipify.org?format=json';
const askIp = async (via) => {
  const started = Date.now();
  let timer;
  const reply = (async () => (await (await via(ECHO)).json()).ip)();
  try {
    const ip = await Promise.race([reply, new Promise((_, no) => { timer = setTimeout(() => no(new Error('timeout')), 60_000); })]);
    if (typeof ip !== 'string') throw new Error('unexpected reply');
    return { ip, ms: Date.now() - started };
  } finally { clearTimeout(timer); }
};

async function compare({ run = 1 } = {}) {
  busy(true);
  let direct;
  let leaving = false;
  try {
    show('source', 'busy', `${label(run)}Asking api.ipify.org directly…`);
    direct = await askIp((u) => fetch(u));
    log(`api.ipify.org directly: answered in ${direct.ms} ms`);
    show('source', 'busy', `${label(run)}Asking again through the mixnet (opening a tunnel first if needed)…`);
    const net = await openTunnel();
    const mixed = await askIp((u) => net.fetch(u));
    log(`api.ipify.org via mixnet: answered in ${mixed.ms} ms`);
    const differ = direct.ip !== mixed.ip;
    show('source', differ ? 'ok' : 'fail', `Seen directly: ${direct.ip} (${direct.ms} ms). Seen through the mixnet: ${mixed.ip} (${mixed.ms} ms). ${differ ? 'The addresses differ.' : 'The addresses are the SAME.'}`);
  } catch (e) {
    log(`IP comparison failed: ${e?.message ?? e}`);
    if (direct) leaving = nextTunnel('compare', run);
    if (leaving) return;
    show('source', 'fail', `IP comparison failed: ${reason(e)}. ${direct ? 'Reload the page to try a new tunnel.' : 'The direct request got no answer; no tunnel was used.'}`);
  } finally { if (!leaving) busy(false); }
}

// The buttons start disabled in the HTML: this script is several megabytes, and a click before
// it has loaded would do nothing.
for (const b of document.querySelectorAll('button')) b.disabled = false;
show('status', 'idle', 'Ready. No tunnel yet.');
let resume;
try { resume = JSON.parse(sessionStorage.getItem(RESUME)); sessionStorage.removeItem(RESUME); } catch { /* start fresh */ }
if (resume) {
  lines = resume.lines;
  if (resume.action === 'relay') { $('raw').value = resume.raw; relay(resume); }
  else if (resume.action === 'compare') compare(resume);
  else { $('chain').value = resume.chain; $('addr').value = resume.who; check(resume); }
}
