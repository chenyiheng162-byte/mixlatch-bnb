import { getAddress } from 'viem';
import { openMixnet } from '../src/mixnet.mjs';
import { createMixRpc, MixRouteError } from '../src/transport.mjs';
import { CHAINS, broadcast, checkTestnetTx, waitForReceipt, walletStatus } from '../src/bnb.mjs';

const $ = (id) => document.getElementById(id);
let lines = [];
const log = (s) => { lines.push(s); $('log').textContent = lines.join('\n'); };
const show = (id, state, text) => { const el = $(id); el.hidden = false; el.dataset.state = state; el.textContent = text; };
let tunnel;
const openTunnel = () => {
  if (!tunnel) {
    log('opening mixnet tunnel…');
    // forget the tunnel only if opening it failed: a second setup on a live tunnel is rejected
    tunnel = openMixnet().then((t) => { log('tunnel ready'); return t; }, (e) => { tunnel = undefined; throw e; });
  }
  return tunnel;
};
// one tunnel, one action at a time
const busy = (on) => { $('go').disabled = on; $('ip').disabled = on; $('send').disabled = on; };

// A page can open only one tunnel. When it fails, the check moves on to a new one by reloading
// the page, up to MAX_TUNNELS in all. The state for that stays in this tab and is read once.
const MAX_TUNNELS = 3;
const RESUME = 'mixlatch-resume';

$('go').onclick = () => check();

async function check({ run = 1, started = Date.now() } = {}) {
  const chain = $('chain').value;
  $('result').hidden = true;
  let who;
  try { who = getAddress($('addr').value.trim()); }
  catch { return show('status', 'fail', 'That is not a valid address. Nothing was sent.'); }

  busy(true);
  const elapsed = () => `${Math.round((Date.now() - started) / 1000)} s`;
  let step = 'Connecting to the mixnet';
  const tick = () => show('status', 'busy', `${run > 1 ? `Tunnel ${run} of ${MAX_TUNNELS}: ` : ''}${step}… ${elapsed()} elapsed`);
  tick();
  const timer = setInterval(tick, 500);
  let connected = false;
  try {
    const net = await openTunnel();
    connected = true;
    step = 'Tunnel ready, asking the RPC node through it';
    tick();
    const rpc = rpcFor(chain, net, 2); // two attempts, then a new tunnel: sooner than asking a silent one four times
    const s = await walletStatus(rpc, chain, who);
    log(JSON.stringify(s, null, 2));
    const rows = [['Network', `${chain} (chain id ${s.chainId})`], ['Block', s.block], [chain === 'bsc-testnet' ? 'tBNB' : 'BNB', s.native], ...Object.entries(s.tokens), ['Address', s.address]];
    $('result').replaceChildren(...rows.flatMap(([k, v]) => [['dt', k], ['dd', v]].map(([tag, text]) => Object.assign(document.createElement(tag), { textContent: String(text) }))));
    $('result').hidden = false;
    show('status', 'ok', `Success in ${elapsed()}, through the mixnet.`);
  } catch (e) {
    log(`failed: ${e.message ?? e}`);
    // an answer from the node is final; anything else is the tunnel's fault
    if (run < MAX_TUNNELS && navigator.onLine && (!connected || e instanceof MixRouteError)) {
      log(`reloading the page for tunnel ${run + 1} of ${MAX_TUNNELS}; nothing was sent in clear`);
      try {
        sessionStorage.setItem(RESUME, JSON.stringify({ run: run + 1, started, chain, who, lines }));
        location.reload();
        return;
      } catch { /* no session storage: report the failure instead */ }
    }
    show('status', 'fail', `Failed after ${elapsed()}: ${String(e.message ?? e).replace(/[\s.;]+$/, '')}. Nothing was sent in clear. ${connected ? 'Try again, or reload the page for a new tunnel.' : 'Reload the page to try a new tunnel.'}`);
  } finally {
    clearInterval(timer);
    busy(false);
  }
}

const rpcFor = (chain, net, attempts) => createMixRpc({
  endpoints: CHAINS[chain].endpoints, fetch: net.fetch, attempts,
  onAttempt: (a) => log(`${a.method} -> ${new URL(a.url).host} via mixnet: ${a.ok ? 'ok' : a.error} (${a.ms} ms)`),
});

// Relays a transaction the visitor signed elsewhere. BSC testnet only, whatever the network
// menu says; it is checked before a tunnel is opened and the page never sees a key.
$('send').onclick = async () => {
  let tx;
  try { tx = checkTestnetTx($('raw').value); }
  catch (e) {
    if (/private key/.test(e.message)) $('raw').value = '';
    return show('relay', 'fail', `Refused: ${e.message}.`);
  }
  busy(true);
  const started = Date.now();
  const elapsed = () => `${Math.round((Date.now() - started) / 1000)} s`;
  let step = 'Connecting to the mixnet';
  const tick = () => show('relay', 'busy', `${step}… ${elapsed()} elapsed`);
  tick();
  const timer = setInterval(tick, 500);
  let sending = false;
  const link = () => Object.assign(document.createElement('a'), { href: `https://testnet.bscscan.com/tx/${tx.hash}`, textContent: tx.hash, rel: 'noreferrer', target: '_blank' });
  try {
    const rpc = rpcFor('bsc-testnet', await openTunnel());
    step = 'Tunnel ready, relaying';
    sending = true;
    await broadcast(rpc, tx.raw);
    step = 'Accepted by the node, waiting for a block';
    const r = await waitForReceipt(rpc, tx.hash);
    log(JSON.stringify(r, null, 2));
    show('relay', r.success ? 'ok' : 'fail', `${r.success ? 'Mined' : 'Mined but reverted'} in block ${r.block}, relayed through the mixnet in ${elapsed()}. `);
    $('relay').append(link());
  } catch (e) {
    log(`relay failed: ${e.message}`);
    show('relay', 'fail', `Not confirmed after ${elapsed()}: ${String(e.message).replace(/[\s.;]+$/, '')}. ${sending ? 'It may still have been sent; relaying the same bytes again cannot pay twice. ' : 'Nothing was sent. Reload the page to try a new tunnel. '}`);
    if (sending) $('relay').append(link());
  } finally {
    clearInterval(timer);
    busy(false);
  }
};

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

$('ip').onclick = async () => {
  busy(true);
  try {
    show('source', 'busy', 'Asking api.ipify.org directly…');
    const direct = await askIp((u) => fetch(u));
    log(`api.ipify.org directly: answered in ${direct.ms} ms`);
    show('source', 'busy', 'Asking again through the mixnet (opening a tunnel first if needed)…');
    const net = await openTunnel();
    const mixed = await askIp((u) => net.fetch(u));
    log(`api.ipify.org via mixnet: answered in ${mixed.ms} ms`);
    const differ = direct.ip !== mixed.ip;
    show('source', differ ? 'ok' : 'fail', `Seen directly: ${direct.ip} (${direct.ms} ms). Seen through the mixnet: ${mixed.ip} (${mixed.ms} ms). ${differ ? 'The addresses differ.' : 'The addresses are the SAME.'}`);
  } catch (e) {
    log(`IP comparison failed: ${e.message}`);
    show('source', 'fail', `IP comparison failed: ${e.message}. Reload the page to try a new tunnel.`);
  } finally { busy(false); }
};

// The buttons start disabled in the HTML: this script is several megabytes, and a click before
// it has loaded would do nothing.
for (const b of document.querySelectorAll('button')) b.disabled = false;
show('status', 'idle', 'Ready. No tunnel yet.');
let resume;
try { resume = JSON.parse(sessionStorage.getItem(RESUME)); sessionStorage.removeItem(RESUME); } catch { /* start fresh */ }
if (resume) {
  $('chain').value = resume.chain;
  $('addr').value = resume.who;
  lines = resume.lines;
  check(resume);
}
