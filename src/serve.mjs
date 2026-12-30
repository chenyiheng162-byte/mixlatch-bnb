// Local JSON-RPC endpoint for tools that only take an RPC URL (viem, ethers, cast).
// It listens on the loopback address only and forwards through the mixnet transport.
import http from 'node:http';

const MAX_BODY = 512 * 1024;
const MAX_BATCH = 20;

export function createRpcServer(rpc) {
  const answer = async (call) => {
    const id = call?.id ?? null;
    if (typeof call?.method !== 'string') return { jsonrpc: '2.0', id, error: { code: -32600, message: 'invalid request' } };
    try {
      return { jsonrpc: '2.0', id, result: await rpc.request({ method: call.method, params: call.params ?? [] }) };
    } catch (e) {
      return { jsonrpc: '2.0', id, error: { code: Number.isInteger(e.code) ? e.code : -32603, message: e.message, data: e.data } };
    }
  };

  return http.createServer(async (req, res) => {
    const send = (status, body) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    // A web page must not be able to use this port: a foreign Host means DNS
    // rebinding, an Origin means a browser, and JSON forces a CORS preflight.
    // On a Unix socket there is no port to compare; examples/inside.mjs forwards from some loopback port.
    const port = req.socket.localPort;
    const hostOk = port === undefined ? /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? '') : [`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host);
    if (!hostOk || req.headers.origin !== undefined) return send(403, { error: 'local, non-browser clients only' });
    if (req.method !== 'POST' || !/^application\/json\b/i.test(req.headers['content-type'] ?? '')) return send(415, { error: 'POST application/json' });
    let body = '';
    req.setEncoding('utf8'); // a character may arrive split over two chunks
    try {
      for await (const chunk of req) {
        body += chunk;
        if (body.length > MAX_BODY) return send(413, { error: 'request too large' });
      }
    } catch { return; } // the client went away mid-request; unhandled, this would stop the server
    let call;
    try { call = JSON.parse(body); }
    catch { return send(200, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }); }
    if (!Array.isArray(call)) return send(200, await answer(call));
    if (!call.length || call.length > MAX_BATCH) return send(200, { jsonrpc: '2.0', id: null, error: { code: -32600, message: `batch of 1 to ${MAX_BATCH} calls` } });
    send(200, await Promise.all(call.map(answer)));
  });
}
