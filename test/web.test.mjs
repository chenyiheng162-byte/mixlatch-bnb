// Runs the web page's own scripts (web/app.mjs, web/race.mjs) against a small stand-in for the
// browser and scripted tunnels, to check what a visitor is told and which tunnels are used.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { encodeAbiParameters, encodeEventTopics, keccak256, parseAbi, parseAbiParameters, recoverTransactionAddress } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { REGISTRY } from '../src/agent.mjs';

const { outputFiles } = await build({ entryPoints: [new URL('../web/app.mjs', import.meta.url).pathname], bundle: true, format: 'iife', write: false, conditions: ['browser'] });
const script = outputFiles[0].text;
const account = privateKeyToAccount(generatePrivateKey());
const sign = (chainId) => account.signTransaction({ type: 'legacy', chainId, nonce: 0, to: account.address, value: 0n, gas: 21_000n, gasPrice: 1n });
const answer = (body) => (body instanceof Response ? body : new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, ...body })));

// tunnels: what the tunnel in each frame does, in the order the frames are opened. null = it does
// not open, 'hangs' = it never says, else (method) => reply body or a throw.
// The 20 s before another tunnel joins pass in 5 ms, unless `alone` keeps them out of reach.
// quick: the page's limits of a minute or more pass in 20 ms
async function visit({ tunnels, fields = {}, press, failure = 'operation timed out', quick = false, online = true, alone = false, again, twice = false, change, csp = true }) {
  const seen = { opened: 0, most: 0, frames: new Set(), sent: [], asked: [], fetches: 0 };
  const make = () => {
    const el = { dataset: {}, value: '', kids: [], texts: [], append(...k) { this.kids.push(...k); }, replaceChildren(...k) { this.kids = k; }, after(n) { n.under = this; }, remove() { seen.frames.delete(this); } };
    let text = '';
    Object.defineProperty(el, 'textContent', { get: () => text, set: (v) => { text = v; el.texts.push(v); } });
    return el;
  };
  const el = Object.fromEntries(['go', 'agent', 'leak', 'ip', 'send', 'registration', 'status', 'result', 'bypass', 'source', 'relay', 'raw', 'chain', 'addr', 'log', 'recording', 'recording-note', 'player'].map((id) => [id, make()]));
  el.chain.value = 'bsc-testnet';
  const body = { append(frame) {
    assert.equal(frame.src, 'tunnel.html');
    const n = ++seen.opened;
    const tunnel = tunnels[n - 1];
    seen.frames.add(frame);
    seen.most = Math.max(seen.most, seen.frames.size);
    frame.contentWindow = { openTunnel: async () => {
      if (!tunnel) throw new Error(failure);
      if (tunnel === 'hangs') return new Promise(() => {});
      return { fetch: async (url, init) => {
        const { method, params } = init ? JSON.parse(init.body) : { method: 'ip' };
        seen.asked.push([n, method, new URL(url).host]);
        if (method === 'eth_sendRawTransaction') seen.sent.push(params[0]);
        return answer(await tunnel(method, params));
      } };
    } };
    setImmediate(() => frame.onload());
  } };
  const listeners = new Set();
  const document = { body, getElementById: (id) => el[id], createElement: make, querySelectorAll: () => [el.go, el.agent, el.leak, el.ip, el.send],
    addEventListener: (type, f) => { if (type === 'securitypolicyviolation') listeners.add(f); }, removeEventListener: (type, f) => listeners.delete(f) };
  new Function('document', 'navigator', 'indexedDB', 'fetch', 'setTimeout', 'setInterval', script)(
    document, { onLine: online }, {}, async (url, init) => {
      seen.fetches++;
      await new Promise((r) => setTimeout(r, 30));
      if (press !== 'leak') return answer({ ip: '192.0.2.1' });
      // the bypass try: the browser refuses it, and reports its policy only when the policy was the reason
      if (csp) for (const f of listeners) f({ blockedURI: url });
      throw new TypeError('Failed to fetch');
    }, quick ? (f, ms) => setTimeout(f, ms >= 60_000 ? 20 : ms) : (f, ms) => setTimeout(f, ms === 30_000 ? 5 : ms), // 30 s: the note that points to the recording
    (f, ms) => setInterval(f, ms === 20_000 && !alone ? 5 : ms));
  Object.entries(fields).forEach(([id, value]) => { el[id].value = value; });
  el[press].onclick();
  const disabledAtStart = Object.fromEntries(['go', 'agent', 'leak', 'ip', 'send', 'chain', 'addr', 'raw'].map((id) => [id, el[id].disabled]));
  if (twice) el[press].onclick(); // a second press while the first is still running
  const box = { send: 'relay', go: 'status', ip: 'source', agent: 'registration', leak: 'bypass' }[press];
  const settled = async () => { for (let i = 0; i < 500 && !['ok', 'fail'].includes(el[box].dataset.state); i++) await new Promise((r) => setTimeout(r, 10)); };
  await settled();
  if (again) { again(); el[press].onclick(); await settled(); }
  if (change) { change(el); await new Promise((r) => setTimeout(r, 5)); }
  await new Promise((r) => setTimeout(r, 5));
  return { ...seen, left: seen.frames.size, state: el[box].dataset.state, text: el[box].textContent, texts: el[box].texts, links: el[box].kids, log: el.log.textContent, raw: el.raw.value, disabled: el.send.disabled,
    disabledAtStart, resultHidden: el.result.hidden, relayHidden: el.relay.hidden, bypassHidden: el.bypass.hidden, statusText: el.status.textContent,
    recording: { hidden: el.recording.hidden, note: el['recording-note'].textContent, video: el.player.src, under: el.recording.under === el[box] } };
}
const after = (ms, v) => new Promise((r) => setTimeout(r, ms, v));
const silent = () => { throw new Error('timeout'); };
const raw = await sign(97);
const mines = (method) => (method === 'eth_sendRawTransaction' ? { result: keccak256(raw) } : { result: { blockNumber: '0x10', status: '0x1', gasUsed: '0x5208' } });
const refuses = (message) => () => ({ error: { code: -32000, message } });

test('a tunnel that answers in time stays the only one', async () => {
  const v = await visit({ tunnels: [mines, mines, mines], fields: { raw }, press: 'send', alone: true });
  assert.equal(v.state, 'ok', v.log);
  assert.equal(v.opened, 1);
  assert.deepEqual(v.sent, [raw]);
});

test('while waiting, the page says how many tunnels have started, the limit, and the time elapsed', async () => {
  const slow = (method) => after(200, mines(method));
  const v = await visit({ tunnels: [slow, 'hangs', mines], fields: { raw }, press: 'send' });
  assert.equal(v.state, 'ok', v.log);
  assert.ok(v.texts.some((t) => /1 of up to 6 new tunnels started, 1 still trying/.test(t)), v.texts.join(' | '));
  assert.ok(v.texts.some((t) => /gives up after 6; that can take a few minutes/.test(t)));
  assert.ok(v.texts.some((t) => /\d+ s elapsed/.test(t)));
});

test('slow tunnels are joined by up to two more, the first answer is used and the others are closed', async () => {
  const slow = (method) => after(200, mines(method));
  const v = await visit({ tunnels: [slow, 'hangs', mines, mines], fields: { raw }, press: 'send' });
  assert.equal(v.state, 'ok', v.log);
  assert.match(v.text, /Mined in block 16/);
  assert.equal(v.opened, 3);
  assert.equal(v.most, 3);
  assert.equal(v.left, 1, 'only the winner stays');
  assert.deepEqual([...new Set(v.sent)], [raw]);
  assert.deepEqual(v.asked.filter(([, method]) => method === 'eth_getTransactionReceipt').map(([n]) => n), [3]);
  assert.equal(new Set(v.asked.map(([, , host]) => host)).size, 1, 'one node is enough while the first tunnels work');
  assert.match(v.links[1], /explorer sees your IP address/);
  assert.equal(v.disabled, false);
});

test('a tunnel that does not open, stays silent or never says is replaced, and a silent one is asked once', async () => {
  const v = await visit({ tunnels: [null, silent, 'hangs', 'hangs', 'hangs', mines], fields: { raw }, press: 'send', quick: true });
  assert.equal(v.state, 'ok', v.log);
  assert.equal(v.most, 3, 'never more than three at a time');
  assert.equal(v.asked.filter(([n]) => n === 2).length, 1);
  assert.notEqual(v.asked.find(([n]) => n === 6)[2], v.asked.find(([n]) => n === 2)[2], 'a later tunnel asks the other node');
  assert.match(v.log, /tunnel 3: dropped, did not open within 75 s/);
});

test('an open tunnel is used again, and one that has died since leads to a new race', async () => {
  let dead = false;
  const dies = (method) => { if (dead) silent(); return mines(method); };
  const v = await visit({ tunnels: [dies, mines], fields: { raw }, press: 'send', alone: true, again: () => { dead = true; } });
  assert.equal(v.state, 'ok', v.log);
  assert.deepEqual(v.sent, [raw, raw, raw]);
  assert.equal(v.opened, 2);
  assert.equal(v.left, 1);
});

test('an open tunnel that has gone quiet gets company like a new one, instead of being waited for alone', async () => {
  let quiet = false;
  const v = await visit({ tunnels: [(method) => (quiet ? new Promise(() => {}) : mines(method)), mines], fields: { raw }, press: 'send', again: () => { quiet = true; } });
  assert.equal(v.state, 'ok', v.log);
  assert.equal(v.opened, 2);
  assert.equal(v.left, 1);
  assert.match(v.log, /tunnel 2: answered first, closing 1 other/);
});

test('relay: when the exit dies while waiting for the block, it is asked once and another tunnel finds the receipt', async () => {
  const dies = (method) => (method === 'eth_getTransactionReceipt' ? silent() : mines(method));
  const v = await visit({ tunnels: [dies, mines], fields: { raw }, press: 'send', alone: true });
  assert.equal(v.state, 'ok', v.log);
  assert.match(v.text, /Mined in block 16/);
  assert.equal(v.asked.filter(([n, method]) => n === 1 && method === 'eth_getTransactionReceipt').length, 1);
  assert.deepEqual(v.sent, [raw], 'accepted once is enough');
});

test('a node that turns the request down does not cost the tunnel: the next node is asked through it', async () => {
  let first = true;
  const busy = (method) => { if (first) { first = false; return new Response('', { status: 429 }); } return mines(method); };
  const v = await visit({ tunnels: [busy, mines], fields: { raw }, press: 'send', alone: true });
  assert.equal(v.state, 'ok', v.log);
  assert.equal(v.opened, 1);
  assert.equal(new Set(v.asked.slice(0, 2).map(([, , host]) => host)).size, 2);
});

test('a reply that stops halfway counts as silence, so the page still comes to an end', async () => {
  const stalls = () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"jsonrpc"')); } }));
  const v = await visit({ tunnels: [stalls, null, null, null, null, null], fields: { raw }, press: 'send', quick: true });
  assert.equal(v.state, 'fail', v.log);
  assert.equal(v.asked.length, 1);
  assert.match(v.text, /may still have been sent/);
});

test('relay: six tunnels at most, and the message fits what may have happened', async () => {
  const none = await visit({ tunnels: [null, null, null, null, null, null, mines], fields: { raw }, press: 'send' });
  assert.equal(none.opened, 6);
  assert.equal(none.left, 0);
  assert.match(none.text, /operation timed out\)\. Nothing was sent/);
  const lost = await visit({ tunnels: [silent, null, null, null, null, null], fields: { raw }, press: 'send' });
  assert.match(lost.text, /may still have been sent/, 'the first tunnel may have delivered it');
  const overtaken = await visit({ tunnels: [() => after(50, { error: { code: -32000, message: 'nonce too low' } }), () => new Promise(() => {}), 'hangs'], fields: { raw }, press: 'send' });
  assert.match(overtaken.text, /may still have been sent/, 'another tunnel may have delivered it');
  const offline = await visit({ tunnels: [mines], fields: { raw }, press: 'send', online: false });
  assert.equal(offline.opened, 0);
  assert.match(offline.text, /offline\. Nothing was sent/);
});

test('relay: an answer from the node is final and is reported as a refusal', async () => {
  const v = await visit({ tunnels: [refuses('insufficient funds for gas * price + value'), 'hangs', 'hangs'], fields: { raw }, press: 'send' });
  assert.equal(v.opened, 1);
  assert.match(v.text, /^The node refused it: insufficient funds/);
  // a rate limit is not a refusal: an earlier copy may have got through
  const limited = await visit({ tunnels: [() => ({ error: { code: -32005, message: 'limit exceeded' } }), 'hangs', 'hangs'], fields: { raw }, press: 'send' });
  assert.match(limited.text, /may still have been sent/);
  assert.doesNotMatch(limited.text, /refused it/);
});

test('relay: mainnet, unprotected legacy transactions and keys never open a tunnel', async () => {
  for (const [value, why] of [[await sign(56), /chain 56/], [await sign(undefined), /without a chain id/], [generatePrivateKey(), /never paste a key/]]) {
    // the network menu must not move the relay off testnet
    const v = await visit({ tunnels: [mines], fields: { raw: value, chain: 'bsc' }, press: 'send' });
    assert.equal(v.state, 'fail');
    assert.match(v.text, why);
    assert.equal(v.opened, 0);
    if (/key/.test(why)) assert.equal(v.raw, '', 'a pasted key is cleared from the box');
  }
});

// A sponsor and a node: the sponsor may refuse, the node knows what was sent through any tunnel.
const chain = ({ sponsorable = true, refuse, lose = 0 } = {}) => {
  const mined = new Map();
  return (method, params) => {
    if (method === 'pm_isSponsorable') return { result: { sponsorable } };
    if (method === 'eth_sendRawTransaction') {
      if (refuse) return { error: { code: -32000, message: refuse } };
      const known = mined.has(keccak256(params[0]));
      mined.set(keccak256(params[0]), params[0]);
      if (lose-- > 0) silent();
      return known ? { error: { code: -32000, message: 'transaction rejected as a copy' } } : { result: keccak256(params[0]) };
    }
    const tx = mined.get(params[0]);
    return { result: tx ? { blockNumber: '0x10', status: '0x1', gasUsed: '0x5a539', logs: [], from: tx } : null };
  };
};
const minted = (inner, id = 7n) => async (method, params) => {
  const reply = inner(method, params);
  if (method !== 'eth_getTransactionReceipt' || !reply.result) return reply;
  const { from: signed, ...receipt } = reply.result;
  const owner = await recoverTransactionAddress({ serializedTransaction: signed });
  const topics = encodeEventTopics({ abi: parseAbi(['event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)']), args: { from: `0x${'0'.repeat(40)}`, to: owner, tokenId: id } });
  return { result: { ...receipt, logs: [{ address: REGISTRY, topics, data: '0x' }] } };
};

test('test agent: a new key registers one, the sponsor is asked first and only it gets the transaction', async () => {
  const v = await visit({ tunnels: [minted(chain())], press: 'agent', alone: true });
  assert.equal(v.state, 'ok', v.log);
  assert.match(v.text, /^Agent 7 registered in block 16/);
  assert.deepEqual(v.asked.map(([, method, host]) => [method, host.split('.')[0]]), [['pm_isSponsorable', 'bsc-megafuel-testnet'], ['eth_sendRawTransaction', 'bsc-megafuel-testnet'], ['eth_getTransactionReceipt', 'bsc-testnet-dataseed']]);
  assert.match(v.links[0].href, /^https:\/\/testnet\.bscscan\.com\/tx\/0x[0-9a-f]{64}$/);
  const twice = await visit({ tunnels: [minted(chain())], press: 'agent', alone: true, again: () => {} });
  assert.equal(new Set(twice.sent).size, 2, 'after a success the next press is a new agent');
});

test('test agent: when the sponsor says no, nothing is sent and the page says so', async () => {
  const no = await visit({ tunnels: [chain({ sponsorable: false })], press: 'agent', alone: true });
  assert.match(no.text, /^Not registered: the sponsor does not pay/);
  assert.equal(no.sent.length, 0);
  const refused = await visit({ tunnels: [chain({ refuse: 'policy limit reached' })], press: 'agent', alone: true });
  assert.match(refused.text, /^Not registered: policy limit reached/);
});

test('test agent: a send whose answer is lost never becomes a second agent', async () => {
  const lost = minted(chain({ lose: 1 }));
  const other = await visit({ tunnels: [lost, lost], press: 'agent', alone: true });
  assert.equal(other.state, 'ok', other.log);
  assert.equal(other.sent.length, 2);
  assert.equal(new Set(other.sent).size, 1, 'the second tunnel sent the same bytes');
  const world = minted(chain({ lose: 1 }));
  const again = await visit({ tunnels: [world, null, null, null, null, null, world], press: 'agent', alone: true, again: () => {} });
  assert.equal(again.state, 'ok', again.log);
  assert.equal(new Set(again.sent).size, 1, 'pressing again sent the same bytes');
  const gone = await visit({ tunnels: [minted(chain({ lose: 1 })), null, null, null, null, null], press: 'agent', alone: true });
  assert.match(gone.text, /^Not confirmed.*may still have been sent/);
  assert.match(gone.text, /without reloading.*same transaction/i);
  assert.match(gone.text, /after a reload.*new registration/i);
  const none = await visit({ tunnels: [null, null, null, null, null, null], press: 'agent' });
  assert.match(none.text, /Nothing was sent\./);
});

test('IP comparison and wallet check use the same race', async () => {
  const ip = await visit({ tunnels: [null, () => ({ ip: '198.51.100.7' }), 'hangs', 'hangs'], press: 'ip' });
  assert.equal(ip.state, 'ok', ip.log);
  assert.match(ip.text, /The addresses differ/);
  const check = await visit({ tunnels: [null, silent, null, silent, null, null], fields: { addr: account.address }, press: 'go' });
  assert.equal(check.opened, 6);
  assert.match(check.text, /Nothing was sent in clear/);
  assert.equal(new Set(check.asked.map(([, , host]) => host)).size, 2, 'tunnels 4 to 6 ask the other node');
});

test('when no tunnel gives an answer the visitor gets a plain reason and the recording; after an answer neither', async () => {
  const nym = 'tunnel error: gateway selection error: experienced an issue with internal client components: ';
  const gateway = `${nym}gateway client error (AU7HpPBMAdTQDkSM64spZYn4vxGZJoLTxzjgQrYDjfo7): `;
  const none = [null, null, null, null, null, null];
  for (const [press, fields] of [['go', { addr: account.address }], ['ip', {}], ['send', { raw }]]) {
    const v = await visit({ tunnels: none, fields, press, failure: `${gateway}There was a network error: Connection closed normally` });
    assert.match(v.text, /could not connect to a Nym entry gateway/);
    assert.doesNotMatch(v.text, /AU7Hp/);
    assert.match(v.log, /AU7Hp/, 'the log keeps the original error');
    assert.equal(v.recording.hidden, false);
    assert.equal(v.recording.under, true, 'next to the button that was pressed');
    assert.match(v.recording.video, /^pitch\.mp4/);
  }
  const why = async (failure) => (await visit({ tunnels: none, fields: { addr: account.address }, press: 'go', failure })).text;
  assert.match(await why(`${nym}failed to resolve a query to nym API: there was an issue with the REST request: error sending request`), /could not reach the Nym directory/);
  const handshake = await why(`${gateway}Failed to finish registration handshake: error on the remote: timed out waiting for a handshake message`);
  assert.match(handshake, /entry gateway did not finish the connection/);
  assert.doesNotMatch(handshake, /AU7Hp|port 9001/);
  const hangs = await visit({ tunnels: none.map(() => 'hangs'), fields: { addr: account.address }, press: 'go', quick: true });
  assert.match(hangs.text, /did not open in time.*port 9001/);

  const slow = await visit({ tunnels: [(method) => after(200, mines(method)), 'hangs', 'hangs'], fields: { raw }, press: 'send' });
  assert.equal(slow.state, 'ok', slow.log);
  assert.match(slow.recording.note, /longer than usual/, 'said while the page was waiting');
  assert.equal(slow.recording.hidden, true);
  const refused = await visit({ tunnels: [refuses('insufficient funds')], fields: { raw }, press: 'send' });
  assert.equal(refused.recording.hidden, true, 'a refusal by the node is not a tunnel problem');
});

test('changing the address or the transaction retires the result that belonged to the old one', async () => {
  const word = (v) => encodeAbiParameters(parseAbiParameters('uint256'), [v]);
  const agg = encodeAbiParameters(parseAbiParameters('(bool,bytes)[]'), [[[true, word(97n)], [true, word(16n)], [true, word(0n)]]]);
  const wallet = (method) => (method === 'eth_call' ? { result: agg } : mines(method));
  const check = await visit({ tunnels: [wallet], fields: { addr: account.address }, press: 'go', alone: true,
    change: (el) => { el.addr.value = account.address; el.addr.oninput(); } });
  assert.ok(check.texts.some((t) => /Success in .* for 0x[0-9a-fA-F]{40} on bsc-testnet/.test(t)), check.texts.join(' | '));
  assert.equal(check.resultHidden, true, 'the old balances are gone');
  assert.match(check.statusText, /previous result no longer applies/);
  const relay = await visit({ tunnels: [mines], fields: { raw }, press: 'send', alone: true,
    change: (el) => { el.raw.value = '0x00'; el.raw.oninput(); } });
  assert.equal(relay.relayHidden, true, 'the old receipt is gone');
});

test('a second press while one action runs starts nothing, and the inputs are locked meanwhile', async () => {
  const slow = (method) => after(200, mines(method));
  const v = await visit({ tunnels: [slow, mines], fields: { raw }, press: 'send', alone: true, twice: true });
  assert.equal(v.state, 'ok', v.log);
  assert.equal(v.opened, 1, 'no second race');
  assert.deepEqual(v.sent, [raw]);
  assert.deepEqual(Object.values(v.disabledAtStart), [true, true, true, true, true, true, true, true]);
  const leak = await visit({ tunnels: [mines], press: 'leak', twice: true });
  assert.equal(leak.fetches, 1, 'the bypass try is not doubled either');
});

test('the bypass button says "Blocked" only when the browser reports that its policy stopped the request', async () => {
  const blocked = await visit({ tunnels: [], press: 'leak' });
  assert.equal(blocked.state, 'ok', blocked.log);
  assert.match(blocked.text, /^Blocked: .*Content-Security-Policy/);
  // the same failed request with no report, as when the network is down and no policy is in force
  const unknown = await visit({ tunnels: [], press: 'leak', csp: false });
  assert.equal(unknown.state, 'fail', unknown.log);
  assert.match(unknown.text, /^Inconclusive: /);
  assert.equal(unknown.opened, 0);
});

test('the page and the tunnel frame allow no RPC host, and no more than the single page did', async () => {
  const before = { 'default-src': "'self'", 'script-src': "'self' 'wasm-unsafe-eval' blob:", 'worker-src': "'self' blob:", 'style-src': "'self' 'unsafe-inline'", 'connect-src': "'self' blob: data: https://validator.nymtech.net https://api.ipify.org wss:" };
  for (const file of ['index.html', 'tunnel.html']) {
    const html = await readFile(new URL(`../web/${file}`, import.meta.url), 'utf8');
    for (const part of html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1].split('; ')) {
      const [name, ...sources] = part.split(' ');
      for (const source of sources) assert.ok(before[name]?.split(' ').includes(source), `${file}: ${name} ${source}`);
    }
    assert.match(html, /default-src 'self';.*connect-src /);
  }
});

test('the recorded numbers on the page are the ones in the routing report', async () => {
  const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');
  const [page, report] = await Promise.all([read('../web/index.html'), read('../docs/ROUTING_REPORT.md')]);
  const shown = page.match(/<dl id="evidence">([\s\S]*?)<\/dl>/)[1];
  const [, stopped, all] = shown.match(/stopped (\d+) of (\d+)/);
  assert.ok(report.includes(`The guard stopped ${stopped} of ${all}.`));
  const [, ok, visits, median, slowest] = shown.match(/(\d+) of (\d+) visits on GitHub-hosted machines \(median ([\d.]+) s, slowest (\d+) s\)/);
  assert.match(report, new RegExp(`\\| new \\| ${visits} \\| ${ok} \\(100%\\) \\| ${median} s \\| 0 \\| ${slowest} s \\|`));
  const [, own, ownAll] = shown.match(/(\d+) of (\d+) from our own busy machine/);
  assert.ok(report.includes(`${own} of the ${ownAll} visits`));
  const [, answered, sent, rate, exits] = shown.match(/(\d+) of (\d+) \((.+?)\), through (\d+) different/);
  const [, up, tried] = shown.match(/(\d+) of (\d+) came up/);
  assert.ok(report.includes(`${tried} tunnels tried, ${up} came up, ${exits} different exit addresses. Mixnet requests: ${answered} succeeded of ${sent} attempted (${rate})`));
  const [, mixed, direct] = shown.match(/(\d+) ms through the mixnet, (\d+) ms directly/);
  assert.ok(report.includes(`| BSC testnet eth_call (wallet status) | bsc-testnet-dataseed.bnbchain.org | ${direct} | ${mixed} |`));
  assert.ok(report.includes(shown.match(/tx\/(0x[0-9a-f]{64})/)[1]));
});

test('an address whose capitals do not match its checksum is not looked up', async () => {
  const v = await visit({ tunnels: [mines], fields: { addr: '0x000000000000000000000000000000000000DeaD' }, press: 'go', alone: true });
  assert.equal(v.state, 'fail');
  assert.match(v.text, /checksum/);
  assert.equal(v.opened, 0);
});

test('empty and short addresses get a format error, not a checksum warning', async () => {
  for (const addr of ['', '0x1234']) {
    const v = await visit({ tunnels: [mines], fields: { addr }, press: 'go', alone: true });
    assert.equal(v.state, 'fail');
    assert.match(v.text, /not a valid address/);
    assert.doesNotMatch(v.text, /checksum/);
    assert.equal(v.opened, 0);
  }
});
