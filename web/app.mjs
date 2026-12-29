import { createMixRpc, MixRouteError, withTimeout } from '../src/transport.mjs';
import { CHAINS, broadcast, checkTestnetTx, readAddress, waitForReceipt, walletStatus } from '../src/bnb.mjs';
import { SPONSOR, agentUri, isSponsored, mintedAgent, signRegistration } from '../src/agent.mjs';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { LANES, race, sweep } from './race.mjs';

const $ = (id) => document.getElementById(id);
const lines = [];
const log = (s) => { lines.push(s); $('log').textContent = lines.join('\n'); };
const show = (id, state, text) => { const el = $(id); el.hidden = false; el.dataset.state = state; el.textContent = text; };
// Entry gateway failures in plain words. The log keeps the original text.
const PORT = 'Gateways usually listen on port 9001, which a restricted network may block. Another network, such as a phone hotspot, may work';
const reason = (e) => {
  const text = String(e?.message ?? e).replace(/[\s.;]+$/, '');
  if (/query to nym API/.test(text)) return 'this browser could not reach the Nym directory (validator.nymtech.net), which lists the entry gateways. The network or a browser extension may be blocking it';
  if (/gateway client error.*There was a network error/.test(text)) return `this browser could not connect to a Nym entry gateway. ${PORT}`;
  if (/last one: did not open within/.test(text)) return `no mixnet tunnel gave an answer, and the last one did not open in time. ${PORT}`;
  if (/gateway (client|selection) error/.test(text)) return 'no mixnet tunnel gave an answer, and the last entry gateway did not finish the connection (its own error is in the request log)';
  return text;
};

// Someone whose tunnel is slow or does not open can still see a working run. The box is moved under
// the one of the button that was pressed: the relay box is far down the page. While the page is
// trying there is only a link, so that a video being watched does not vanish when the answer comes.
const SLOW_MS = 30_000;
let active; // the box of the action that is running
let gaveUp = false;
const recording = (note, play = false) => {
  $(active).after($('recording'));
  $('recording').hidden = false;
  $('recording-note').textContent = note;
  $('player').hidden = !play;
  if (play) $('player').src = 'pitch.mp4#t=12';
};

// A silent exit is not asked again, the action moves to new tunnels. A node that turns the request
// down shows that the exit works, so the next node is asked through the same tunnel.
// The first tunnels all start with the same node.
const rpcFor = (chain, tunnel, endpoints = CHAINS[chain].endpoints) => createMixRpc({
  endpoints: endpoints.map((_, i, all) => all[(i + Math.floor((tunnel.turn - 1) / LANES)) % all.length]), fetch: tunnel.net.fetch, attempts: 2, retrySilent: false,
  onAttempt: (a) => tunnel.closed || log(`tunnel ${tunnel.n}: ${a.method} -> ${new URL(a.url).host} via mixnet: ${a.ok ? 'answered' : a.error} (${a.ms} ms)`),
});

let live; // the tunnel that won, kept for the next action
// Runs action(tunnel) through the live tunnel or a new one, joined by others while there is no answer;
// the first answer counts. So an action must be safe to repeat. An error from the
// node is an answer too; a MixRouteError is the tunnel's fault.
async function viaMixnet(step, action) {
  const ask = (tunnel) => action(tunnel).then((value) => ({ value }), (error) => { if (error instanceof MixRouteError) throw error; return { error }; });
  step(`${live ? 'Asking through the open tunnel' : 'Opening a mixnet tunnel and asking through it'}, with more tunnels alongside if it takes long. It gives up after six new tunnels; that can take a few minutes`);
  const kept = live;
  live = undefined; // if every tunnel fails, none is left
  const progress = ({ started, running, max }) => step(started
    ? `Trying mixnet tunnels: ${started} of up to ${max} new tunnels started, ${running} still trying. It gives up after ${max}; that can take a few minutes`
    : 'Asking through the open tunnel, with new tunnels alongside if it takes long');
  const { lane, value: answer } = await race({ log, ask, live: kept, progress }).catch((e) => {
    gaveUp = navigator.onLine;
    if (gaveUp) recording('What a working run looks like, recorded on 24 December 2026 with the waiting cut out:', true);
    throw e;
  });
  live = lane;
  if (answer.error) throw answer.error;
  return answer.value;
}

// Shows progress in a box while work(step, elapsed) runs; one action at a time. The inputs are
// locked too, so the answer on screen always belongs to the network and address on screen.
let running = false;
async function run(box, work) {
  if (running) return;
  running = true;
  const started = Date.now();
  const elapsed = () => `${Math.round((Date.now() - started) / 1000)} s`;
  let now = '';
  const tick = () => show(box, 'busy', `${now}… ${elapsed()} elapsed`);
  const busy = (on) => { for (const id of ['go', 'agent', 'leak', 'ip', 'send', 'chain', 'addr', 'raw']) $(id).disabled = on; };
  busy(true);
  active = box;
  gaveUp = false;
  $('recording').hidden = true;
  const timer = setInterval(tick, 500);
  const slow = setTimeout(() => recording('This is taking longer than usual, and the page is still trying. If this network blocks port 9001, no tunnel will open. A working run, recorded earlier:'), SLOW_MS);
  try { await work((s) => { now = s; tick(); }, elapsed); } finally { clearInterval(timer); clearTimeout(slow); if (!gaveUp) $('recording').hidden = true; busy(false); running = false; }
}

$('go').onclick = () => {
  const chain = $('chain').value;
  $('result').hidden = true;
  let who;
  try { who = readAddress($('addr').value); }
  catch (e) { return show('status', 'fail', /checksum/.test(e.message) ? 'Check that address for a typo: its capital letters do not match its checksum. Nothing was sent.' : 'That is not a valid address. Nothing was sent.'); }

  return run('status', async (step, elapsed) => {
    try {
      const s = await viaMixnet(step, (tunnel) => walletStatus(rpcFor(chain, tunnel), chain, who));
      log(JSON.stringify(s, null, 2));
      const rows = [['Network', `${chain} (chain id ${s.chainId})`], ['Block', s.block], [chain === 'bsc-testnet' ? 'tBNB' : 'BNB', s.native], ...Object.entries(s.tokens), ['Address', s.address]];
      $('result').replaceChildren(...rows.flatMap(([k, v]) => [['dt', k], ['dd', v]].map(([tag, text]) => Object.assign(document.createElement(tag), { textContent: String(text) }))));
      $('result').hidden = false;
      show('status', 'ok', `Success in ${elapsed()}, through the mixnet, for ${who} on ${chain}.`);
    } catch (e) {
      log(`failed: ${e?.message ?? e}`);
      show('status', 'fail', `Failed after ${elapsed()}: ${reason(e)}. Nothing was sent in clear. Press the button again for new tunnels.`);
    }
  });
};

const explorerLink = (box, hash) => $(box).append(
  Object.assign(document.createElement('a'), { href: `https://testnet.bscscan.com/tx/${hash}`, textContent: hash, rel: 'noreferrer', target: '_blank' }),
  ' (this link opens over your normal connection, so the explorer sees your IP address)');

// A real transaction for a visitor without a wallet: a new key signs one ERC-8004 registration and
// the sponsor pays the gas. The key is not kept anywhere, only the signed bytes are. A registration that was
// not confirmed is kept, so that pressing again sends the same bytes and cannot register twice.
let pending;
$('agent').onclick = () => run('registration', async (step, elapsed) => {
  let accepted = false;
  try {
    if (!pending) {
      const uri = agentUri({ name: 'Mixlatch test agent', description: 'Throwaway test identity from the Mixlatch web demo, registered over the Nym mixnet. Nobody holds its key any more.' });
      pending = { ...await signRegistration({ account: privateKeyToAccount(generatePrivateKey()), uri }), sent: 0 };
      log(`signed in this page: ${pending.hash}, from new address ${pending.from}`);
    }
    const tx = pending;
    try {
      await viaMixnet(step, async (tunnel) => {
        const sponsor = rpcFor('bsc-testnet', tunnel, [SPONSOR]);
        if (!tx.sent && !await isSponsored(sponsor, tx)) throw new Error('the sponsor does not pay for registrations at the moment');
        tx.sent++;
        return broadcast(sponsor, tx.raw);
      });
    } catch (e) {
      // Another tunnel's copy, or one from an earlier press, may have arrived: then the chain knows.
      if (e instanceof MixRouteError || !(tx.sent > 1 || /already|known|node returned/i.test(e.message))) throw e;
      log(`the sponsor answered "${e.message}" to a copy; looking for the first one on chain`);
    }
    accepted = true;
    const r = await viaMixnet(() => step('Sent, waiting for a block'), (tunnel) => waitForReceipt(rpcFor('bsc-testnet', tunnel), tx.hash, { retrySilent: false, pick: (receipt) => ({ agentId: mintedAgent(receipt, tx.from) }) }));
    log(JSON.stringify(r, null, 2));
    pending = undefined;
    const done = r.success && r.agentId !== undefined;
    show('registration', done ? 'ok' : 'fail', done ? `Agent ${r.agentId} registered in block ${r.block}, through the mixnet in ${elapsed()}. You paid nothing and used no wallet. ` : `Mined in block ${r.block}, but no agent was registered. `);
    explorerLink('registration', tx.hash);
  } catch (e) {
    log(`registration failed: ${e?.message ?? e}`);
    if (pending?.sent && (accepted || e instanceof MixRouteError)) {
      show('registration', 'fail', `Not confirmed after ${elapsed()}: ${reason(e)}. It may still have been sent. Retry in this tab without reloading to resend the same transaction. After a reload, pressing again starts a new registration. `);
      explorerLink('registration', pending.hash);
    } else {
      pending = undefined;
      show('registration', 'fail', e instanceof MixRouteError ? `Failed after ${elapsed()}: ${reason(e)}. Nothing was sent. Press the button again for new tunnels.` : `Not registered: ${reason(e)}. The other buttons still work.`);
    }
  }
});

// Relays a transaction the visitor signed elsewhere. BSC testnet only, whatever the network
// menu says; it is checked before a tunnel is opened and the page never sees its key.
// Sending the same bytes through several tunnels is safe: a nonce is used only once.
$('send').onclick = () => {
  let tx;
  try { tx = checkTestnetTx($('raw').value); }
  catch (e) {
    if (/private key/.test(e.message)) $('raw').value = '';
    return show('relay', 'fail', `Refused: ${e.message}.`);
  }
  const link = () => explorerLink('relay', tx.hash);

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
      // "nonce too low" can mean that another tunnel's copy got there first. A rate limit (-32005)
      // says nothing about a copy whose reply was lost earlier.
      if (accepted || (lost ? sent > 0 : e.code === -32005 || (sent > 1 && /nonce too low/i.test(e.message)))) {
        show('relay', 'fail', `Not confirmed after ${elapsed()}: ${reason(e)}. It may still have been sent; relaying the same bytes again cannot pay twice. `);
        link();
      } else if (lost) show('relay', 'fail', `Failed after ${elapsed()}: ${reason(e)}. Nothing was sent. Press the button again for new tunnels.`);
      else show('relay', 'fail', `The node refused it: ${reason(e)}.`);
    }
  });
};

let leaking = false;
$('leak').onclick = async () => {
  if (leaking || running) return;
  leaking = true;
  $('leak').disabled = true;
  const url = CHAINS[$('chain').value].endpoints[0];
  const host = new URL(url).host;
  // A request can fail for many reasons (no network, a server without CORS headers), so a failure
  // alone proves nothing: only the browser's own report says that the policy stopped it.
  let report;
  const reported = new Promise((ok) => { report = (e) => { if (e.blockedURI.includes(host)) ok(true); }; });
  document.addEventListener('securitypolicyviolation', report);
  try {
    await fetch(url, { method: 'POST', body: '{}' });
    log(`LEAK: a direct request to ${url} got through`);
    show('bypass', 'fail', `LEAK: a direct request to ${host} got through.`);
  } catch {
    // the report can arrive just after the failure
    if (await Promise.race([reported, new Promise((ok) => setTimeout(() => ok(false), 1000))])) {
      log(`blocked: the browser refused a direct request to ${url} (Content-Security-Policy)`);
      show('bypass', 'ok', `Blocked: the browser refused a direct request to ${host} (Content-Security-Policy).`);
    } else {
      log(`inconclusive: a direct request to ${url} failed, but the browser did not report a Content-Security-Policy block`);
      show('bypass', 'fail', `Inconclusive: a direct request to ${host} failed, but this browser did not report that its Content-Security-Policy stopped it, so it may have left this computer.`);
    }
  } finally { document.removeEventListener('securitypolicyviolation', report); leaking = false; if (!running) $('leak').disabled = false; }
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

// A result belongs to the inputs it was asked with. Changing them retires it instead of leaving
// an answer on screen that looks like it is about the new network, address or transaction.
const retireCheck = () => {
  $('result').hidden = true;
  if (['ok', 'fail'].includes($('status').dataset.state)) show('status', 'idle', 'The network or address changed, so the previous result no longer applies. Press "Check through mixnet" for the new one.');
};
$('addr').oninput = retireCheck;
$('chain').onchange = () => { retireCheck(); $('bypass').hidden = true; };
$('raw').oninput = () => { $('relay').hidden = true; };

// The buttons start disabled in the HTML: a click before this script has loaded would do nothing.
for (const b of document.querySelectorAll('button')) b.disabled = false;
show('status', 'idle', 'Ready. No tunnel yet.');
sweep().catch(() => {}); // keys left by a tab that was closed
