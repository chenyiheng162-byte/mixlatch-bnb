import { openMixnet } from '../src/mixnet.mjs';
import { createMixRpc } from '../src/transport.mjs';
import { CHAINS, walletStatus } from '../src/bnb.mjs';

const $ = (id) => document.getElementById(id);
const log = (s) => { $('log').textContent += `\n${s}`; };
let tunnel;

$('go').onclick = async () => {
  $('go').disabled = true;
  try {
    const chain = $('chain').value;
    if (!tunnel) {
      log('opening mixnet tunnel…');
      // forget the tunnel only if opening it failed: a second setup on a live tunnel is rejected
      tunnel = openMixnet().then((t) => { log('tunnel ready'); return t; }, (e) => { tunnel = undefined; throw e; });
    }
    const net = await tunnel;
    const rpc = createMixRpc({
      endpoints: CHAINS[chain].endpoints, fetch: net.fetch,
      onAttempt: (a) => log(`${a.method} -> ${new URL(a.url).host} via mixnet: ${a.ok ? 'ok' : a.error} (${a.ms} ms)`),
    });
    log(JSON.stringify(await walletStatus(rpc, chain, $('addr').value.trim()), null, 2));
  } catch (e) {
    log(`failed: ${e.message} (nothing was sent in clear; reload the page to get a new tunnel)`);
  } finally { $('go').disabled = false; }
};

$('leak').onclick = async () => {
  const url = CHAINS[$('chain').value].endpoints[0];
  try {
    await fetch(url, { method: 'POST', body: '{}' });
    log(`LEAK: a direct request to ${url} got through`);
  } catch {
    log(`blocked: the browser refused a direct request to ${url} (Content-Security-Policy)`);
  }
};
