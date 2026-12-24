// Starts the unmodified BNB Chain MCP server through examples/bnb-mcp.mjs, asks it for public data
// over MCP, and compares the answers with a separate clearnet client (this process, not the server).
// Usage: npm i --no-save @bnb-chain/mcp@1.6.0 && node scripts/mcp-check.mjs [path to the server's dist/index.js]
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createPublicClient, http } from 'viem';
import { bsc, bscTestnet } from 'viem/chains';

const server = process.argv[2] ?? 'node_modules/@bnb-chain/mcp/dist/index.js';
const child = spawn(process.execPath, [fileURLToPath(new URL('../examples/bnb-mcp.mjs', import.meta.url)), server], { stdio: ['pipe', 'pipe', 'pipe'] });
const log = [];
createInterface({ input: child.stderr }).on('line', (l) => { log.push(l); console.error(l); });
const waiting = new Map();
createInterface({ input: child.stdout }).on('line', (l) => {
  let m; try { m = JSON.parse(l); } catch { return; }
  waiting.get(m.id)?.(m); waiting.delete(m.id);
});
let n = 0;
const send = (m) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
const ask = (method, params) => new Promise((resolve, reject) => {
  const id = ++n;
  const timer = setTimeout(() => reject(new Error(`${method}: no answer`)), 600_000);
  waiting.set(id, (m) => { clearTimeout(timer); resolve(m); });
  send({ id, method, params });
});
const tool = async (name, args) => {
  const started = Date.now();
  const m = await ask('tools/call', { name, arguments: args });
  return { tool: name, args, ms: Date.now() - started, isError: Boolean(m.error || m.result?.isError), text: m.error?.message ?? m.result.content[0].text };
};
// Remote addresses the server process holds, asked of the operating system rather than of our own code.
const sockets = () => {
  try {
    const worker = execFileSync('pgrep', ['-P', String(child.pid)], { encoding: 'utf8' }).trim().split('\n').join(',');
    return [...new Set(execFileSync('lsof', ['-nP', '-a', '-p', worker, '-i'], { encoding: 'utf8' }).match(/->\S+/g) ?? [])].map((s) => s.slice(2));
  } catch { return []; }
};

let failed = false;
child.on('exit', (code) => { if (waiting.size) { console.error(`server exited early (${code})`); process.exit(1); } });
try {
  await ask('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'mcp-check', version: '1' } });
  send({ method: 'notifications/initialized' });
  // Fixed past block and a fixed token, so that the comparison does not race the chain.
  const block = 90000000;
  const usdt = '0x55d398326f99059fF775485246999027B3197955';
  const rows = [];
  rows.push(await tool('get_block_by_number', { blockNumber: String(block), network: 'bsc' }));
  rows.push(await tool('get_erc20_token_info', { tokenAddress: usdt, network: 'bsc' }));
  rows.push(await tool('get_chain_info', { network: 'bsc-testnet' }));
  const during = sockets();
  const other = await tool('get_chain_info', { network: 'ethereum' }); // not a BNB Chain address: must fail
  const main = createPublicClient({ chain: bsc, transport: http('https://bsc-dataseed.bnbchain.org') });
  const testnet = createPublicClient({ chain: bscTestnet, transport: http('https://bsc-testnet-rpc.publicnode.com') });
  const hash = (await main.getBlock({ blockNumber: BigInt(block) })).hash;
  const symbol = await main.readContract({ address: usdt, abi: [{ type: 'function', name: 'symbol', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] }], functionName: 'symbol' });
  const checks = {
    'block hash equals the clearnet client\'s': !rows[0].isError && rows[0].text.includes(hash),
    'token symbol equals the clearnet client\'s': !rows[1].isError && rows[1].text.includes(symbol),
    'testnet chain id equals the clearnet client\'s': !rows[2].isError && rows[2].text.includes(String(await testnet.getChainId())),
    'a non-BNB RPC address is refused': /mixlatch: refused POST/.test(other.text), // the server reports it as text
    'RPC calls show up in the log as sent via the mixnet': log.some((l) => / via mixnet .*: ok/.test(l)),
  };
  failed = Object.values(checks).includes(false);
  console.log(JSON.stringify({
    at: new Date().toISOString(), node: process.version, platform: process.platform,
    serverSha256: createHash('sha256').update(readFileSync(server)).digest('hex'),
    checks, calls: [...rows, other].map((r) => ({ ...r, text: r.text.slice(0, 300) })),
    remoteAddressesHeldByTheServer: during, log: log.filter((l) => l.startsWith('[mixlatch]')),
  }, null, 1));
} catch (e) { console.error(e.message); failed = true; }
child.kill('SIGINT');
process.exit(failed ? 1 : 0);
