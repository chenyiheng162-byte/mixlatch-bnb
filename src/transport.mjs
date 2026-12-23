// Fail-closed JSON-RPC over an injected fetch. There is deliberately no default
// for `fetch`: the caller must pass the mixnet fetch, so a missing tunnel can
// never silently become a clearnet request.

export class MixRouteError extends Error {
  constructor(message, attempts) {
    super(message);
    this.name = 'MixRouteError';
    this.attempts = attempts;
  }
}

// Methods that are safe to repeat. Broadcasting is repeat-safe too: a signed
// transaction has one hash and a node accepts it once.
const RETRYABLE = new Set([
  'eth_blockNumber', 'eth_chainId', 'eth_gasPrice', 'eth_getBalance', 'eth_getTransactionCount',
  'eth_call', 'eth_getCode', 'eth_getTransactionReceipt', 'eth_getBlockByNumber',
  'eth_estimateGas', 'eth_sendRawTransaction',
]);

export function createMixRpc({ endpoints, fetch, attempts = 4, timeoutMs = 60_000, onAttempt }) {
  if (typeof fetch !== 'function') throw new TypeError('createMixRpc: pass the mixnet fetch explicitly');
  if (!endpoints?.length) throw new TypeError('createMixRpc: no endpoints');
  for (const e of endpoints) {
    if (new URL(e).protocol !== 'https:') throw new TypeError(`createMixRpc: ${e} is not https`);
  }
  let next = 0;
  let id = 0;

  async function request({ method, params = [] }) {
    if (!RETRYABLE.has(method)) throw new MixRouteError(`method not allowed: ${method}`, []);
    const log = [];
    for (let i = 0; i < attempts; i++) {
      const url = endpoints[next % endpoints.length];
      const started = Date.now();
      let body;
      try {
        const res = await withTimeout(fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
        }), timeoutMs);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        body = await res.json();
        if (!body || (body.result === undefined && !body.error)) throw new Error('not a JSON-RPC reply');
      } catch (err) {
        const entry = { url, ok: false, ms: Date.now() - started, error: String(err?.message ?? err) };
        log.push(entry);
        onAttempt?.({ method, ...entry });
        next++; // rotate to another endpoint, still through the same fetch
        continue;
      }
      onAttempt?.({ method, url, ok: true, ms: Date.now() - started });
      if (body.error) {
        const e = new Error(body.error.message ?? 'RPC error');
        e.code = body.error.code;
        throw e; // the node answered; retrying elsewhere would hide the answer
      }
      return body.result;
    }
    throw new MixRouteError(`${method}: ${attempts} mixnet attempts failed; nothing was sent in clear`, log);
  }

  return { request };
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms); }),
  ]).finally(() => clearTimeout(timer));
}
