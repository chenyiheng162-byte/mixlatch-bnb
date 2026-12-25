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

// Read-only methods, plus relaying a signed transaction (repeat-safe: it has one
// hash and a node accepts it once). Anything that needs a key is refused, and so
// are stateful filters, which would break when the endpoint rotates.
export const ALLOWED_METHODS = new Set([
  'eth_blockNumber', 'eth_chainId', 'eth_gasPrice', 'eth_maxPriorityFeePerGas', 'eth_feeHistory',
  'eth_getBalance', 'eth_getTransactionCount', 'eth_call', 'eth_getCode', 'eth_getStorageAt',
  'eth_estimateGas', 'eth_getLogs', 'eth_getTransactionByHash', 'eth_getTransactionReceipt',
  'eth_getBlockByNumber', 'eth_getBlockByHash', 'eth_sendRawTransaction', 'net_version', 'web3_clientVersion',
  'pm_isSponsorable', // asks a BNB Chain gas sponsor whether it would pay; changes nothing
]);

// retrySilent: false gives up after a request that brought no complete reply, because the same
// tunnel is unlikely to do better; an error from a node still moves on to the next node.
export function createMixRpc({ endpoints, fetch, attempts = 4, timeoutMs = 60_000, retrySilent = true, onAttempt }) {
  if (typeof fetch !== 'function') throw new TypeError('createMixRpc: pass the mixnet fetch explicitly');
  if (!endpoints?.length) throw new TypeError('createMixRpc: no endpoints');
  for (const e of endpoints) {
    if (new URL(e).protocol !== 'https:') throw new TypeError(`createMixRpc: ${e} is not https`);
  }
  let next = 0;
  let id = 0;
  // Requests running side by side can fail on the same endpoint: move past it once, not once each.
  const rotate = (from) => { if (endpoints[next % endpoints.length] === from) next++; };

  async function request({ method, params = [] }) {
    if (!ALLOWED_METHODS.has(method)) throw Object.assign(new MixRouteError(`method not allowed: ${method}`, []), { code: -32601 });
    const log = [];
    for (let i = 0; i < attempts; i++) {
      const url = endpoints[next % endpoints.length];
      const started = Date.now();
      let body;
      let replied = false;
      try {
        // the limit covers the body too: an exit can also go silent halfway through a reply
        body = await withTimeout((async () => {
          const res = await fetch(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
          });
          if (res.ok) return res.json().then((reply) => { replied = true; return reply; });
          replied = true;
          throw new Error(`HTTP ${res.status}`);
        })(), timeoutMs);
        if (!body || (body.result === undefined && !body.error)) throw new Error('not a JSON-RPC reply');
      } catch (err) {
        const entry = { url, ok: false, ms: Date.now() - started, error: String(err?.message ?? err) };
        log.push(entry);
        onAttempt?.({ method, ...entry });
        rotate(url); // to another endpoint, still through the same fetch
        if (!replied && !retrySilent) break;
        continue;
      }
      // -32005 "limit exceeded" is this node declining to serve (the official BSC
      // nodes do so for eth_getLogs), so the next one gets the same question.
      if (body.error?.code === -32005 && i < Math.min(attempts, endpoints.length) - 1) {
        const entry = { url, ok: false, ms: Date.now() - started, error: String(body.error.message) };
        log.push(entry);
        onAttempt?.({ method, ...entry });
        rotate(url);
        continue;
      }
      onAttempt?.({ method, url, ok: true, ms: Date.now() - started });
      if (body.error) {
        const e = new Error(body.error.message ?? 'RPC error');
        e.code = body.error.code;
        e.data = body.error.data; // revert reason, which viem and cast decode
        throw e; // the node answered; retrying elsewhere would hide the answer
      }
      return body.result;
    }
    throw new MixRouteError(`${method}: ${log.length} mixnet attempt${log.length === 1 ? '' : 's'} failed; nothing was sent in clear`, log);
  }

  return { request };
}

export function withTimeout(promise, ms, message = 'timeout') {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); }),
  ]).finally(() => clearTimeout(timer));
}
