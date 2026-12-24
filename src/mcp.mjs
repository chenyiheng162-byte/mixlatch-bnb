// A `fetch` for programs that hard-code their RPC addresses and cannot be pointed at
// `mixlatch serve`, such as the official BNB Chain MCP server. Calls to a known BNB Chain
// RPC host are answered through the mixnet; every other address is refused.
import { createMixRpc } from './transport.mjs';
import { CHAINS } from './bnb.mjs';

// The addresses in bnbchain-mcp's own table, src/evm/chains.ts.
const HOSTS = {
  'bsc-dataseed.binance.org': 'bsc',
  'data-seed-prebsc-1-s1.binance.org': 'bsc-testnet',
  'opbnb-mainnet-rpc.bnbchain.org': 'opbnb',
};

const KEEP_MS = 5_000; // how long an answer nobody waited for is kept for the retry

export function createRpcFetch({ fetch, onAttempt }) {
  const rpcs = {};
  const rpcFor = (chain) => (rpcs[chain] ??= createMixRpc({ endpoints: CHAINS[chain].endpoints, fetch, onAttempt }));

  async function answer(rpc, { id = null, method, params }) {
    try {
      return { jsonrpc: '2.0', id, result: await rpc.request({ method, params }) };
    } catch (e) {
      // A tunnel failure reaches the caller as an RPC error, never as a second try in clear.
      return { jsonrpc: '2.0', id, error: { code: Number.isInteger(e.code) ? e.code : -32000, message: e.message, ...(e.data !== undefined && { data: e.data }) } };
    }
  }

  // viem gives up on a request after 10 s and asks again, up to three times; the first request
  // through a new tunnel can take longer. So a request the caller gave up on keeps running, and
  // the identical one that follows gets its answer. createMixRpc has its own time limit.
  const running = new Map();
  const once = (key, start, signal) => {
    const earlier = running.get(key);
    if (earlier?.abandoned) { earlier.abandoned = false; earlier.watch(signal); return earlier.reply; }
    const job = { abandoned: false, settled: false };
    const drop = () => { if (running.get(key) === job) running.delete(key); };
    const later = () => setTimeout(drop, KEEP_MS).unref();
    job.watch = (s) => {
      if (job.settled) return drop(); // this caller takes the finished answer
      s?.addEventListener('abort', () => { if (!job.settled) job.abandoned = true; }, { once: true });
    };
    job.reply = start().finally(() => { job.settled = true; if (job.abandoned) later(); else drop(); });
    running.set(key, job);
    job.watch(signal);
    return job.reply;
  };

  return async function rpcFetch(input, init) {
    const request = new Request(input, init && { ...init, signal: undefined });
    const { hostname } = new URL(request.url);
    const chain = Object.hasOwn(HOSTS, hostname) ? HOSTS[hostname] : undefined;
    if (!chain || request.method !== 'POST') throw new TypeError(`mixlatch: refused ${request.method} to ${hostname}, not a known BNB Chain RPC`);
    const body = await request.json();
    const rpc = rpcFor(chain);
    if (Array.isArray(body)) return Response.json(await Promise.all(body.map((call) => answer(rpc, call))));
    const { id = null, method, params } = body;
    const reply = await once(JSON.stringify([chain, method, params]), () => answer(rpc, body), init?.signal ?? undefined);
    return Response.json({ ...reply, id });
  };
}
