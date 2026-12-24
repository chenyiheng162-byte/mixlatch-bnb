// Runs the web page's own script (web/app.mjs) against a small stand-in for the browser and a
// scripted mixnet, to check what a visitor is told and when the page moves to a new tunnel.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { keccak256 } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

const { outputFiles } = await build({
  entryPoints: [new URL('../web/app.mjs', import.meta.url).pathname], bundle: true, format: 'iife', write: false, conditions: ['browser'],
  plugins: [{ name: 'fake-mixnet', setup: (b) => {
    b.onResolve({ filter: /mixnet\.mjs$/ }, () => ({ path: 'mixnet', namespace: 'fake' }));
    b.onLoad({ filter: /.*/, namespace: 'fake' }, () => ({ contents: 'export const openMixnet = () => fakeMixnet();' }));
  } }],
});
const script = outputFiles[0].text;
const account = privateKeyToAccount(generatePrivateKey());
const sign = (chainId) => account.signTransaction({ type: 'legacy', chainId, nonce: 0, to: account.address, value: 0n, gas: 21_000n, gasPrice: 1n });
const answer = (body) => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, ...body }));

// tunnels: what each page load's tunnel does; null = it does not open, else (method) => reply body or a throw
// quick: the page's limits of a minute or more pass in 20 ms
async function visit({ tunnels, fields = {}, press, quick = false }) {
  const store = new Map();
  const seen = { opened: 0, loads: 0, sent: [], hosts: [] };
  let el;
  const load = () => {
    seen.loads++;
    const make = () => ({ dataset: {}, value: '', textContent: '', kids: [], append(...k) { this.kids.push(...k); }, replaceChildren(...k) { this.kids = k; } });
    el = Object.fromEntries(['go', 'leak', 'ip', 'send', 'status', 'result', 'bypass', 'source', 'relay', 'raw', 'chain', 'addr', 'log'].map((id) => [id, make()]));
    el.chain.value = 'bsc-testnet';
    const tunnel = tunnels[seen.loads - 1];
    const fakeMixnet = async () => {
      seen.opened++;
      if (!tunnel) throw new Error('operation timed out');
      if (tunnel === 'hangs') return new Promise(() => {});
      return { fetch: async (url, init) => {
        if (!init) return answer(tunnel('ip'));
        const { method, params } = JSON.parse(init.body);
        seen.hosts.push(new URL(url).host);
        if (method === 'eth_sendRawTransaction') seen.sent.push(params[0]);
        return answer(tunnel(method));
      } };
    };
    const document = { getElementById: (id) => el[id], createElement: make, querySelectorAll: () => [el.go, el.leak, el.ip, el.send] };
    const sessionStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
    new Function('document', 'sessionStorage', 'location', 'navigator', 'fetch', 'fakeMixnet', 'setTimeout', script)(
      document, sessionStorage, { reload: () => setImmediate(load) }, { onLine: true }, async () => answer({ ip: '192.0.2.1' }), fakeMixnet,
      quick ? (f, ms) => setTimeout(f, ms >= 60_000 ? 20 : ms) : setTimeout);
  };
  load();
  Object.entries(fields).forEach(([id, value]) => { el[id].value = value; });
  el[press].onclick();
  const box = { send: 'relay', go: 'status', ip: 'source' }[press];
  for (let i = 0; i < 500 && !['ok', 'fail'].includes(el[box].dataset.state); i++) await new Promise((r) => setTimeout(r, 10));
  return { ...seen, state: el[box].dataset.state, text: el[box].textContent, links: el[box].kids, log: el.log.textContent, raw: el.raw.value, disabled: el.send.disabled, stored: store.size };
}
const silent = () => { throw new Error('timeout'); };
const raw = await sign(97);
const mines = (method) => (method === 'eth_sendRawTransaction' ? { result: keccak256(raw) } : { result: { blockNumber: '0x10', status: '0x1', gasUsed: '0x5208' } });

test('relay: a tunnel that does not open and one that goes silent lead to the next, with the same bytes', async () => {
  const v = await visit({ tunnels: [null, silent, mines], fields: { raw }, press: 'send' });
  assert.equal(v.state, 'ok', v.log);
  assert.match(v.text, /Mined in block 16/);
  assert.equal(v.loads, 3);
  assert.deepEqual([...new Set(v.sent)], [raw]);
  assert.match(v.links[1], /explorer sees your IP address/);
  assert.equal(v.stored, 0, 'the signed bytes do not stay in session storage');
  assert.equal(v.disabled, false);
});

test('relay: five tunnels at most, and the message fits what may have happened', async () => {
  const none = await visit({ tunnels: [null, null, null, null, null, mines], fields: { raw }, press: 'send' });
  assert.equal(none.loads, 5);
  assert.match(none.text, /operation timed out\. Nothing was sent/);
  const lost = await visit({ tunnels: [silent, null, null, null, null], fields: { raw }, press: 'send' });
  assert.match(lost.text, /may still have been sent/, 'the first tunnel may have delivered it');
});

test('relay: an answer from the node is final and is reported as a refusal', async () => {
  const v = await visit({ tunnels: [() => ({ error: { code: -32000, message: 'insufficient funds for gas * price + value' } })], fields: { raw }, press: 'send' });
  assert.equal(v.loads, 1);
  assert.match(v.text, /^The node refused it: insufficient funds/);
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

test('wallet check and IP comparison also move on to a new tunnel', async () => {
  const ip = await visit({ tunnels: [null, () => ({ ip: '198.51.100.7' })], press: 'ip' });
  assert.equal(ip.state, 'ok', ip.log);
  assert.match(ip.text, /The addresses differ/);
  const check = await visit({ tunnels: [null, silent, silent, null, null], fields: { addr: account.address }, press: 'go' });
  assert.equal(check.loads, 5);
  assert.match(check.text, /Nothing was sent in clear/);
  assert.equal(check.hosts.length, 2, 'a silent tunnel is asked once');
  assert.notEqual(check.hosts[0], check.hosts[1], 'the next tunnel asks the other node');
});

test('a tunnel that never says whether it opened is given up on', async () => {
  const v = await visit({ tunnels: ['hangs', () => ({ ip: '198.51.100.7' })], press: 'ip', quick: true });
  assert.equal(v.state, 'ok', v.log);
  assert.equal(v.loads, 2);
  assert.match(v.log, /did not open within 75 s/);
});

test('the recorded numbers on the page are the ones in the routing report', async () => {
  const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');
  const [page, report] = await Promise.all([read('../web/index.html'), read('../docs/ROUTING_REPORT.md')]);
  const shown = page.match(/<dl id="evidence">([\s\S]*?)<\/dl>/)[1];
  const [, stopped, all] = shown.match(/stopped (\d+) of (\d+)/);
  assert.ok(report.includes(`The guard stopped ${stopped} of ${all}.`));
  const [, answered, sent, rate, exits] = shown.match(/(\d+) of (\d+) \((.+?)\), through (\d+) different/);
  const [, up, tried] = shown.match(/(\d+) of (\d+) came up/);
  assert.ok(report.includes(`${tried} tunnels tried, ${up} came up, ${exits} different exit addresses. Mixnet requests: ${answered} succeeded of ${sent} attempted (${rate})`));
  const [, mixed, direct] = shown.match(/(\d+) ms through the mixnet, (\d+) ms directly/);
  assert.ok(report.includes(`| BSC testnet eth_call (wallet status) | bsc-testnet-dataseed.bnbchain.org | ${direct} | ${mixed} |`));
  assert.ok(report.includes(shown.match(/tx\/(0x[0-9a-f]{64})/)[1]));
});
