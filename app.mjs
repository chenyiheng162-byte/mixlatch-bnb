import { getAddress } from 'viem';
import { openMixnet } from '../src/mixnet.mjs';
import { createMixRpc } from '../src/transport.mjs';
import { CHAINS, walletStatus } from '../src/bnb.mjs';

const $ = (id) => document.getElementById(id);
let lines = [];
const log = (s) => { lines.push(s); $('log').textContent = lines.join('\n'); };
const show = (id, state, text) => { const el = $(id); el.hidden = false; el.dataset.state = state; el.textContent = text; };
let tunnel;

$('go').onclick = async () => {
  const chain = $('chain').value;
  $('result').hidden = true;
  let who;
  try { who = getAddress($('addr').value.trim()); }
  catch { return show('status', 'fail', 'That is not a valid address. Nothing was sent.'); }

  $('go').disabled = true;
  const started = Date.now();
  const elapsed = () => `${Math.round((Date.now() - started) / 1000)} s`;
  let step = 'Connecting to the mixnet';
  const tick = () => show('status', 'busy', `${step}… ${elapsed()} elapsed`);
  tick();
  const timer = setInterval(tick, 500);
  let connected = false;
  try {
    if (!tunnel) {
      log('opening mixnet tunnel…');
      // forget the tunnel only if opening it failed: a second setup on a live tunnel is rejected
      tunnel = openMixnet().then((t) => { log('tunnel ready'); return t; }, (e) => { tunnel = undefined; throw e; });
    }
    const net = await tunnel;
    connected = true;
    step = 'Tunnel ready, asking the RPC node through it';
    tick();
    const rpc = createMixRpc({
      endpoints: CHAINS[chain].endpoints, fetch: net.fetch,
      onAttempt: (a) => log(`${a.method} -> ${new URL(a.url).host} via mixnet: ${a.ok ? 'ok' : a.error} (${a.ms} ms)`),
    });
    const s = await walletStatus(rpc, chain, who);
    log(JSON.stringify(s, null, 2));
    const rows = [['Network', `${chain} (chain id ${s.chainId})`], ['Block', s.block], [chain === 'bsc-testnet' ? 'tBNB' : 'BNB', s.native], ...Object.entries(s.tokens), ['Address', s.address]];
    $('result').replaceChildren(...rows.flatMap(([k, v]) => [['dt', k], ['dd', v]].map(([tag, text]) => Object.assign(document.createElement(tag), { textContent: String(text) }))));
    $('result').hidden = false;
    show('status', 'ok', `Success in ${elapsed()}, through the mixnet.`);
  } catch (e) {
    log(`failed: ${e.message}`);
    show('status', 'fail', `Failed after ${elapsed()}: ${String(e.message).replace(/[\s.;]+$/, '')}. Nothing was sent in clear. ${connected ? 'Try again, or reload the page for a new tunnel.' : 'Reload the page to try a new tunnel.'}`);
  } finally {
    clearInterval(timer);
    $('go').disabled = false;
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
