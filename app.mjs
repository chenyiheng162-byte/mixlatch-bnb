import { getAddress } from 'viem';
import { createMixRpc, MixRouteError, withTimeout } from '../src/transport.mjs';
import { CHAINS, broadcast, checkTestnetTx, waitForReceipt, walletStatus } from '../src/bnb.mjs';
import { LANES, race, sweep } from './race.mjs';

const $ = (id) => document.getElementById(id);
const lines = [];
const log = (s) => { lines.push(s); $('log').textContent = lines.join('\n'); };
const show = (id, state, text) => { const el = $(id); el.hidden = false; el.dataset.state = state; el.textContent = text; };
const reason = (e) => String(e?.message ?? e).replace(/[\s.;]+$/, '');

// A silent exit is not asked again, the action moves to new tunnels. A node that turns the request
// down shows that the exit works, so the next node is asked through the same tunnel.
// The first tunnels all start with the same node.
const rpcFor = (chain, tunnel) => createMixRpc({
  endpoints: CHAINS[chain].endpoints.map((_, i, all) => all[(i + Math.floor((tunnel.turn - 1) / LANES)) % all.length]), fetch: tunnel.net.fetch, attempts: 2, retrySilent: false,
  onAttempt: (a) => tunnel.closed || log(`tunnel ${tunnel.n}: ${a.method} -> ${new URL(a.url).host} via mixnet: ${a.ok ? 'answered' : a.error} (${a.ms} ms)`),
});

let live; // the tunnel that won, kept for the next action
// Runs action(tunnel) through the live tunnel or a new one, joined by others while there is no answer;
// the first answer counts. So an action must be safe to repeat. An error from the
// node is an answer too; a MixRouteError is the tunnel's fault.
async function viaMixnet(step, action) {
  const ask = (tunnel) => action(tunnel).then((value) => ({ value }), (error) => { if (error instanceof MixRouteError) throw error; return { error }; });
  step(`${live ? 'Asking through the open tunnel' : 'Opening a mixnet tunnel and asking through it'}, with more tunnels alongside if it takes long`);
  const kept = live;
  live = undefined; // if every tunnel fails, none is left
  const { lane, value: answer } = await race({ log, ask, live: kept });
  live = lane;
  if (answer.error) throw answer.error;
  return answer.value;
}

// Shows progress in a box while work(step, elapsed) runs; one action at a time.
async function run(box, work) {
  const started = Date.now();
  const elapsed = () => `${Math.round((Date.now() - started) / 1000)} s`;
  let now = '';
  const tick = () => show(box, 'busy', `${now}… ${elapsed()} elapsed`);
  const busy = (on) => { for (const id of ['go', 'ip', 'send']) $(id).disabled = on; };
  busy(true);
  const timer = setInterval(tick, 500);
  try { await work((s) => { now = s; tick(); }, elapsed); } finally { clearInterval(timer); busy(false); }
}

$('go').onclick = () => {
  const chain = $('chain').value;
  $('result').hidden = true;
  let who;
  try { who = getAddress($('addr').value.trim()); }
  catch { return show('status', 'fail', 'That is not a valid address. Nothing was sent.'); }

  return run('status', async (step, elapsed) => {
    try {
      const s = await viaMixnet(step, (tunnel) => walletStatus(rpcFor(chain, tunnel), chain, who));
      log(JSON.stringify(s, null, 2));
      const rows = [['Network', `${chain} (chain id ${s.chainId})`], ['Block', s.block], [chain === 'bsc-testnet' ? 'tBNB' : 'BNB', s.native], ...Object.entries(s.tokens), ['Address', s.address]];
      $('result').replaceChildren(...rows.flatMap(([k, v]) => [['dt', k], ['dd', v]].map(([tag, text]) => Object.assign(document.createElement(tag), { textContent: String(text) }))));
      $('result').hidden = false;
      show('status', 'ok', `Success in ${elapsed()}, through the mixnet.`);
    } catch (e) {
      log(`failed: ${e?.message ?? e}`);
      show('status', 'fail', `Failed after ${elapsed()}: ${reason(e)}. Nothing was sent in clear. Press the button again for new tunnels.`);
    }
  });
};

// Relays a transaction the visitor signed elsewhere. BSC testnet only, whatever the network
// menu says; it is checked before a tunnel is opened and the page never sees a key.
// Sending the same bytes through several tunnels is safe: a nonce is used only once.
$('send').onclick = () => {
  let tx;
  try { tx = checkTestnetTx($('raw').value); }
  catch (e) {
    if (/private key/.test(e.message)) $('raw').value = '';
    return show('relay', 'fail', `Refused: ${e.message}.`);
  }
  const link = () => $('relay').append(
    Object.assign(document.createElement('a'), { href: `https://testnet.bscscan.com/tx/${tx.hash}`, textContent: tx.hash, rel: 'noreferrer', target: '_blank' }),
    ' (this link opens over your normal connection, so the explorer sees your IP address)');

  return run('relay', async (step, elapsed) => {
    let sent = 0; // a send that got no answer may still have reached the node
    let accepted = false;
    try {
      await viaMixnet(step, (tunnel) => { sent++; return broadcast(rpcFor('bsc-testnet', tunnel), tx.raw); });
      accepted = true;
      const r = await viaMixnet(() => step('Accepted by the node, waiting for a block'), (tunnel) => waitForReceipt(rpcFor('bsc-testnet', tunnel), tx.hash, { retrySilent: false }));
      log(JSON.stringify(r, null, 2));
      show('relay', r.success ? 'ok' : 'fail', `${r.success ? 'Mined' : 'Mined but reverted'} in block ${r.block}, relayed through the mixnet in ${elapsed()}. `);
      link();
    } catch (e) {
      log(`relay failed: ${e?.message ?? e}`);
      const lost = e instanceof MixRouteError;
      // "nonce too low" can mean that another tunnel's copy got there first
      if (accepted || (lost ? sent > 0 : sent > 1 && /nonce too low/i.test(e.message))) {
        show('relay', 'fail', `Not confirmed after ${elapsed()}: ${reason(e)}. It may still have been sent; relaying the same bytes again cannot pay twice. `);
        link();
      } else if (lost) show('relay', 'fail', `Failed after ${elapsed()}: ${reason(e)}. Nothing was sent. Press the button again for new tunnels.`);
      else show('relay', 'fail', `The node refused it: ${reason(e)}.`);
    }
  });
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
  const ip = await withTimeout((async () => (await (await via(ECHO)).json()).ip)(), 60_000);
  if (typeof ip !== 'string') throw new Error('unexpected reply');
  return { ip, ms: Date.now() - started };
};

$('ip').onclick = () => run('source', async (step) => {
  let direct;
  try {
    step('Asking api.ipify.org directly');
    direct = await askIp((u) => fetch(u));
    log(`api.ipify.org directly: answered in ${direct.ms} ms`);
    const mixed = await viaMixnet(step, async (tunnel) => {
      try { return await askIp((u) => tunnel.net.fetch(u)); } catch (e) { throw new MixRouteError(reason(e), []); }
    });
    log(`api.ipify.org via mixnet: answered in ${mixed.ms} ms`);
    const differ = direct.ip !== mixed.ip;
    show('source', differ ? 'ok' : 'fail', `Seen directly: ${direct.ip} (${direct.ms} ms). Seen through the mixnet: ${mixed.ip} (${mixed.ms} ms). ${differ ? 'The addresses differ.' : 'The addresses are the SAME.'}`);
  } catch (e) {
    log(`IP comparison failed: ${e?.message ?? e}`);
    show('source', 'fail', `IP comparison failed: ${reason(e)}. ${direct ? 'Press the button again for new tunnels.' : 'The direct request got no answer; no tunnel was used.'}`);
  }
});

// The buttons start disabled in the HTML: a click before this script has loaded would do nothing.
for (const b of document.querySelectorAll('button')) b.disabled = false;
show('status', 'idle', 'Ready. No tunnel yet.');
sweep().catch(() => {}); // keys left by a tab that was closed
