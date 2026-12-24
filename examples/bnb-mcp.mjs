// Runs the unmodified BNB Chain MCP server over the Nym mixnet:
//   node examples/bnb-mcp.mjs node_modules/@bnb-chain/mcp/dist/index.js
// A child process opens the tunnel, arms the guard, replaces `fetch` and only then loads the server.
// If the tunnel does not open or does not answer, a new process tries again, three in all; without one the server never
// starts. Standard output belongs to MCP, so notes go to standard error.
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openMixnet } from '../src/mixnet.mjs';
import { armGuard } from '../src/guard.mjs';
import { createMixRpc } from '../src/transport.mjs';
import { CHAINS } from '../src/bnb.mjs';
import { createRpcFetch } from '../src/mcp.mjs';
import { inWorkers, EXIT_REBUILD } from '../src/watch.mjs';

const self = fileURLToPath(import.meta.url);
const say = (s) => console.error(`[mixlatch] ${s}`);
const server = process.argv[2];
if (!server) { say('usage: node examples/bnb-mcp.mjs <path to @bnb-chain/mcp/dist/index.js> [its arguments]'); process.exit(2); }
if (!process.env.MIXLATCH_WORKER) {
  process.exit(await inWorkers(self, { maxRuns: 3, onCrash: () => 1, onRestart: (ms) => say(`trying a new tunnel in ${ms / 1000} s`) }));
}

say('opening mixnet tunnel');
let net;
try { net = await openMixnet(); } catch (e) { say(`tunnel failed: ${e.message ?? e}`); process.exit(EXIT_REBUILD); }
const guard = armGuard();
// An exit can accept the tunnel and then answer nothing. Find out before the agent depends on it.
try { await createMixRpc({ endpoints: CHAINS.bsc.endpoints, fetch: net.fetch, attempts: 1 }).request({ method: 'eth_chainId' }); }
catch (e) { say(`the tunnel opened but does not answer: ${e.message}`); process.exit(EXIT_REBUILD); }
globalThis.fetch = createRpcFetch({
  fetch: net.fetch,
  onAttempt: (a) => say(`${a.method} via mixnet ${new URL(a.url).host}: ${a.ok ? 'ok' : a.error} (${a.ms} ms)`),
});
process.on('exit', () => say(`blocked clearnet attempts: ${guard.blocked.length}`));
say('tunnel up, clearnet guard armed, starting the server');
process.argv.splice(1, 1);
await import(pathToFileURL(server).href);
