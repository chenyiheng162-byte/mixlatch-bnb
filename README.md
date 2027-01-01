# Mixlatch

A fail-closed way for BNB Chain agents and dApps to talk to RPC nodes over the [Nym mixnet](https://nym.com).

[Web demo](https://chenyiheng162-byte.github.io/mixlatch-bnb/) · [Demo video (80 s)](https://chenyiheng162-byte.github.io/mixlatch-bnb/pitch.mp4) · [Routing report](docs/ROUTING_REPORT.md) · [For judges](docs/JUDGES.md)

The video was recorded on an earlier version of the page: it says the page reloads itself for a new tunnel, up to three in all. The page now opens spare tunnels beside a slow one instead ([how it retries](#run)).

An RPC provider normally sees your IP address next to the wallets you ask about. Mixlatch sends JSON-RPC through the mixnet (`@nymproject/mix-fetch`) and has no clearnet fallback: if the mixnet fails, the request fails. In Node, a guard also refuses accidental requests around the mixnet. It stopped 14 of the 17 ways we tried, and the routing report [lists the three it misses](docs/ROUTING_REPORT.md#accidental-bypass).

## The Nym track checklist

| The track asks for | Where to check it |
|---|---|
| Every outbound flow listed as mixnet or clearnet, with each exception explained | [Outbound flows](docs/ROUTING_REPORT.md#outbound-flows) |
| Source IP with and without the mixnet | Web demo, "Compare source IP" button; [report](docs/ROUTING_REPORT.md#source-ip); [routing-check workflow](.github/workflows/routing-check.yml) |
| Detection or prevention of an accidental bypass | `npm run bypass` (offline); [bypass table](docs/ROUTING_REPORT.md#accidental-bypass); [closed container](docs/ROUTING_REPORT.md#a-container-with-no-network); web demo, "Try a clearnet bypass" |
| Latency of at least three flows with and without the mixnet | [Latency](docs/ROUTING_REPORT.md#latency-milliseconds): several tunnels and exits, raw samples in [`docs/latency/`](docs/latency/), tables recomputed by `node scripts/latency-summary.mjs` |
| Working end to end on BNB Chain | Web demo (read a wallet, [register a test agent](#register-an-agent-no-wallet-no-gas) without a wallet or gas, relay a signed testnet transaction); [`status`, `serve` and relay logs](docs/ROUTING_REPORT.md#end-to-end-on-bnb-chain) |

## BNB stack used

- BSC (chain 56), BSC testnet (97) and opBNB (204), with the chain id checked on every wallet read.
- The official BNB Chain dataseed RPC nodes first, other public nodes as failover.
- Multicall3 to read block, BNB and BEP-20 balances (USDT and USDC on BSC) in one mixnet round trip.
- Signed-transaction relay and receipt polling on BSC testnet, including local signing from a nonce read through the mixnet.
- ERC-8004 agent identity on BSC testnet, with the gas paid by the MegaFuel paymaster: the registry and sponsor that BNB Chain's own [bnbagent-sdk](https://github.com/bnb-chain/bnbagent-sdk) uses.
- The official [BNB Chain MCP server](https://github.com/bnb-chain/bnbchain-mcp), unmodified, reading BSC and BSC testnet through the mixnet.

Mixlatch deploys no contract of its own: it protects the network path, not on-chain data.

## What is in the box

| Part | File | What it does |
|---|---|---|
| Transport | `src/transport.mjs` | HTTPS-only JSON-RPC with endpoint failover and timeouts. It has no default `fetch`, so it cannot fall back to clearnet. |
| Node guard | `src/guard.mjs` | After the tunnel is up, refuses and records new TCP connections, DNS queries and UDP sends, except to `*.nymtech.net`, and refuses to start child processes, worker threads or native addons. |
| Local RPC | `src/serve.mjs` | JSON-RPC on `127.0.0.1` for tools that take an RPC URL. Read methods and signed-transaction relay only; refuses signing methods, browser requests and foreign `Host` headers. |
| Browser demo | `web/index.html` | A wallet check through the mixnet under a Content-Security-Policy that leaves the RPC hosts out of `connect-src`, a source IP comparison, and a box that relays a signed BSC testnet transaction. |
| BNB calls | `src/bnb.mjs` | Block, BNB balance and token balances in one Multicall3 call; relay of an already signed transaction and waiting for its receipt. |
| MCP example | `examples/bnb-mcp.mjs`, `src/mcp.mjs` | Runs the unmodified official BNB Chain MCP server with its RPC calls sent through the mixnet. |
| Closed container | `examples/inside.mjs` | Gives an agent in a container without a network one way out: the Unix socket of `mixlatch serve`. |
| Agent identity | `src/agent.mjs`, `examples/register-agent.mjs` | Registers an ERC-8004 identity on BSC testnet without test coins; sponsor check, send and receipt go through the mixnet. |
| Signing example | `examples/sign-and-relay.mjs` | Reads nonce, gas price and balance through the mixnet, signs a BSC testnet transfer on your machine, relays it and waits for the block. |
| Agent | `bin/mixlatch.mjs` | `status`, `watch`, `broadcast` and `serve` on BSC, BSC testnet and opBNB. `watch` retries, and opens a new tunnel in a new process when the old one stops working. |

## Run

Node 22 or later.

```sh
git clone https://github.com/chenyiheng162-byte/mixlatch-bnb.git && cd mixlatch-bnb
npm install
npm test                 # offline, no network
node bin/mixlatch.mjs status bsc-testnet 0x000000000000000000000000000000000000dEaD
node bin/mixlatch.mjs watch bsc <address>
node bin/mixlatch.mjs broadcast bsc-testnet <signed raw tx>   # sends, then waits for the block
node bin/mixlatch.mjs serve bsc-testnet  # http://127.0.0.1:8545, see below
npm run bypass           # which ways around the mixnet the guard stops; offline
node scripts/testnet-tx.mjs new          # throwaway testnet key in ~/.config/mixlatch-testnet/; fund it with tBNB
node scripts/testnet-tx.mjs 0            # signs a 0-value self-transfer offline (argument: nonce)
node examples/sign-and-relay.mjs --dry-run  # reads the nonce through the mixnet, signs, does not send
node examples/sign-and-relay.mjs         # the same, then relays and waits for the block
node examples/register-agent.mjs --dry-run  # asks the gas sponsor through the mixnet, signs, does not send
node examples/register-agent.mjs --name "My agent"  # registers an ERC-8004 identity; needs no coins
npm run build && npx --yes serve web     # browser demo
npm run report           # re-measures on one tunnel and writes docs/measurements.json
npm run report -- --rounds 3             # 20 requests per flow on each of 3+ tunnels, into docs/latency/
node scripts/latency-summary.mjs         # median, p95 and success rate from those raw files
```

In the last measurements a tunnel that opened took 8 to 28 seconds. After that most requests took 1 to 4 seconds, with a slow tail (p95 up to 16 s over six tunnels from one busy machine). The first request to a host is slower, because DNS, TCP and TLS all cross the mixnet too. Opening can fail: 8 of 14 tunnels did not open, all of them in the first hour, and an exit can go silent later, as one of the six did ([latency](docs/ROUTING_REPORT.md#latency-milliseconds)). This suits wallet monitoring and broadcasting, not trading. How often the web page answers depends on where it is opened. On 24 December 2026 it answered 20 of 20 wallet checks on GitHub-hosted runners, median 19.5 seconds, slowest 38 ([details](docs/ROUTING_REPORT.md#web-page-one-tunnel-after-another-or-a-second-one-beside-a-slow-one)). The version before it, which tried one tunnel after another, answered 20 of 20 there too, but only 8 of the 16 visits we let run to the end on our own busy machine with a VPN running ([details](docs/ROUTING_REPORT.md#wallet-check-from-clean-machines)). On a network that blocks the Nym gateways no tunnel can open; the page then says so and shows the recording ([what was simulated](docs/ROUTING_REPORT.md#networks-that-block-the-gateways)). The page prefetches the tunnel script (`web/dist/tunnel.js`, about 18 MB) so the first check does not wait for that download on top of opening a tunnel; on a slow or metered connection that download is the price of opening the page.

When a tunnel dies, `status`, `broadcast` and the signing example (only before it has signed) start again in a new process with a new tunnel (up to 3, or `MIXLATCH_TUNNELS`), and `watch` keeps doing so. A silent exit can take a few minutes to be given up on. The web demo opens one tunnel, or uses the one still open, and, if there is no answer after 20 s, a second and then a third next to it, each in its own hidden frame; it uses the first answer and closes the others. A tunnel that fails or stays silent is asked once and replaced, up to 6 new ones for each question. Every tunnel's entry gateway sees your IP address, and the RPC node can get the same question from more than one exit. A relay sends the same signed bytes through each tunnel, which cannot pay twice. `serve` needs a restart.

## Use it from your own code

Point a tool at `mixlatch serve`, or pass the transport to viem (the package is not on npm; install it from this repository):

```js
import { createPublicClient, custom } from 'viem';
import { openMixnet, armGuard, createMixRpc, CHAINS } from 'mixlatch-bnb';

const net = await openMixnet();
armGuard();
const rpc = createMixRpc({ endpoints: CHAINS.bsc.endpoints, fetch: net.fetch });
const client = createPublicClient({ transport: custom(rpc) });
```

The first request through a new tunnel can take longer than viem's default 10 s HTTP timeout, so raise it when using the local URL: `http(url, { timeout: 300_000 })`. [`scripts/rpc-check.mjs`](scripts/rpc-check.mjs) is a plain viem client that made 11 kinds of read through `serve` on BSC testnet ([log](docs/serve-run.txt)). `cast` and wallets have not been tried. The official BSC nodes decline `eth_getLogs`, so that call moves on to the next endpoint.

## Give an AI agent the official BNB Chain MCP server, over the mixnet

The server has its RPC addresses built in, so it cannot be pointed at `mixlatch serve`. The example loads it, unmodified, after the tunnel is up and the guard is armed, and answers its calls to the BSC, BSC testnet and opBNB nodes through the mixnet. Every other address is refused, including the other chains the server knows.

```sh
npm i --no-save @bnb-chain/mcp@1.6.0
node examples/bnb-mcp.mjs node_modules/@bnb-chain/mcp/dist/index.js   # the command to put in your MCP client
node scripts/mcp-check.mjs                                            # asks it over MCP, compares with clearnet
```

Do not set `PRIVATE_KEY` unless you want the agent to be able to sign: that is the server's own feature and Mixlatch does not restrict it. Opening a tunnel can take longer than some MCP clients wait for a server to start. [What was checked](docs/ROUTING_REPORT.md#the-official-mcp-server).

## Close the agent in a container

The Node guard works inside one process and has known gaps. For an agent you do not trust, let the operating system do it: `serve` runs outside on a Unix socket, the agent runs in a container with `--network none`, and the socket is the only thing they share.

```sh
DIR=$(mktemp -d)
node bin/mixlatch.mjs serve bsc-testnet "$DIR/rpc.sock"      # outside; leave it running
docker run --rm --network none -v "$DIR:$DIR" -v "$PWD:$PWD:ro" -w "$PWD" node:24 \
  node examples/inside.mjs "$DIR/rpc.sock" node scripts/rpc-check.mjs   # inside, RPC at 127.0.0.1:8545
```

The [container-check workflow](.github/workflows/container-check.yml) repeats all 17 bypass attempts this way on Linux, next to an ordinary container as control ([report](docs/ROUTING_REPORT.md#a-container-with-no-network)). An agent that also needs an LLM API has to be given that route separately; this setup blocks it.

## Watch run

`watch` ran for 34 minutes on BSC testnet with its gateway connection cut on purpose after 8: 28 polls succeeded, the 2 after the cut failed, then it rebuilt the tunnel by itself and carried on, with no connection outside the Nym API and gateways. Recovery took about nine and a half minutes. [Details and raw log](docs/ROUTING_REPORT.md#watch-run-and-a-cut-gateway).

## Relay of a pre-signed transaction, on testnet

A signed BSC testnet transaction went out through the mixnet and was mined: [`0x7655da0f…fe0c`](https://testnet.bscscan.com/tx/0x7655da0fea3081d4deb0769a78097b72dcb74440730bd2edac1c0f6584affe0c), block 150197474. The node's reply took 9.3 s and the receipt was in hand 14.5 s after the send started, both over the mixnet and not counting tunnel setup. Details and what did not go through the mixnet: [routing report](docs/ROUTING_REPORT.md#transaction-relay-on-bsc-testnet).

If the node takes a transaction but its reply is lost, the retry gets "already known" or "nonce too low". Mixlatch treats that as sent (for "nonce too low", only if a receipt for this exact hash exists). That path is covered by unit tests; it did not occur in the testnet run.

The project was renamed on 2026-12-23; `docs/broadcast-run.txt` and `docs/watch-run.txt` were recorded before that and keep their original line prefixes.

## Sign locally, relay privately

The relay above signed with a nonce typed by hand. [`examples/sign-and-relay.mjs`](examples/sign-and-relay.mjs) does the whole job in one process: after tunnel setup, the nonce, gas price and balance reads, the relay and the receipt polling all use the mixnet, and the private key is used only for signing on your machine. It signs for chain 97 only and signs nothing if the node reports another chain, a fee above 0.0005 tBNB or too little balance. If the relay is not confirmed, for example because the replies were lost, it prints the signed transaction so you can relay the same one again instead of signing a second.

It has been run end to end on BSC testnet three times on 2026-12-24 with a funded throwaway wallet, and all three transfers to itself were mined. In the last one, [`0x0159c156…aebf`](https://testnet.bscscan.com/tx/0x0159c156b455e9cf2971d325d14646d0e0feb2090ecc53eafdbadf71e8d4aebf) (0.00001 tBNB, block 150327675), every TCP connection was logged: they went only to the Nym API and the entry gateway, and none was opened after the guard was armed. Over the three runs a read before signing took 8 to 31 s (four sent side by side as the first requests of a new tunnel), the relay reply 1.3 to 3.2 s and the receipt request 1.1 to 1.6 s, not counting tunnel setup ([report](docs/ROUTING_REPORT.md#sign-and-relay-in-one-run), [logs](docs/sign-relay-run.txt)). Its tests run against a simulated node ([`test/sign-and-relay.test.mjs`](test/sign-and-relay.test.mjs)). To repeat it with the connection log:

```sh
node scripts/testnet-tx.mjs new          # prints the test address; fund it with tBNB
node --import ./scripts/watch-probe.mjs examples/sign-and-relay.mjs --value 0.00001
```

## Register an agent: no wallet, no gas

An agent's first public act is often to register its identity, and whoever takes that transaction sees the IP address it came from. Press **Register a test agent** in the web demo, or run [`examples/register-agent.mjs`](examples/register-agent.mjs) with your own key in `MIXLATCH_KEY_FILE`. It asks the sponsor whether it pays, signs an ERC-8004 `register` call at gas price 0 on your side, sends it to the sponsor and reads the receipt from a BSC testnet node, all through the mixnet. Pressed on a local copy of the page on 25 December 2026, the button registered agent 3447 in [block 150461199](https://testnet.bscscan.com/tx/0x19e4fa1e251be01d5d596ed0dee9725c206d37f944996f2687483b35008ba520), 52 s after the click. ([log](docs/agent-run.txt))

The web page signs with a new key that it does not keep, so that agent is only a demonstration. If an answer is lost, retry in the same tab without reloading to send the same transaction again. Reloading or closing the tab discards the signed bytes. Pressing the button on a fresh page starts a new registration. The sponsor is a third party on a testnet and can stop paying; then nothing is sent and the page says so. The identity, its text and the time are public. The description is stored the way bnbagent-sdk stores it, so that SDK can read it back. Tests run against a simulated sponsor and node, plus the receipt of [somebody else's sponsored registration](https://testnet.bscscan.com/tx/0xd62530887f8640f7244728e41adeaa5917d6dc53e4a928f37f9f9cd60d1b401b) ([`test/agent.test.mjs`](test/agent.test.mjs), [`test/web.test.mjs`](test/web.test.mjs)).

## Relay from the web page

The demo has a box for a transaction you signed elsewhere (your wallet or a script). It relays it through the mixnet and waits for the block, and takes no private key. Before a tunnel is opened the bytes are parsed: only a signed transaction for chain 97 passes. Mainnet and other chains, legacy transactions without a chain id (replayable anywhere), unsigned transactions and anything that is not a transaction are refused and nothing is sent ([`test/relay.test.mjs`](test/relay.test.mjs)). `node scripts/web-relay.mjs <signed raw tx>` presses the button in headless Chrome. A new zero-value self-transfer was relayed from the box this way: [`0xc2f0ec83…0746`](https://testnet.bscscan.com/tx/0xc2f0ec830e3a4af047bb1bd261af6fc1d4c409559c4346d741c3fff39c6f0746), block 150357996, 27 s after the click ([log](docs/web-relay-run.txt)).

## BEP-20 balances through Multicall3

On BSC mainnet (read only), one `eth_call` to Multicall3 through the mixnet returned the chain id, block 141200324 and the BNB, USDT and USDC balances of the public burn address, in 27 s on the first request of a new tunnel ([log](docs/bep20-read-run.txt)):

```sh
node bin/mixlatch.mjs status bsc 0x000000000000000000000000000000000000dEaD
```

## Routing and measurements

See [docs/ROUTING_REPORT.md](docs/ROUTING_REPORT.md): every outbound flow, the IP comparison, bypass checks and latency.

## Limits

- Transaction relay has been run five times, all on BSC testnet with transfers of 0 or 0.00001 tBNB from one wallet to itself. It has not been run on mainnet or opBNB.
- Hides the network address only. Wallet addresses, calldata and transactions are still visible to the RPC node and on chain.
- Repeated queries for the same address can be linked to each other regardless of IP.
- If Node is told to use an HTTP proxy (`NODE_USE_ENV_PROXY` with `HTTPS_PROXY`), tunnel setup goes through that proxy, and the connection log shows the proxy instead of the Nym hosts.
- Unix domain socket and named pipe connections are not blocked by the Node guard.
- The Node guard is a set of patches inside one process, not an operating-system firewall. A connection opened before it was armed stays usable, a function or class copied out before arming (`spawnSync`, or `Worker` or `dns.resolve4` taken with `require` destructuring) still works, and code that reaches into Node internals can get around it. `npm run bypass` shows the first two, and Unix sockets, getting through ([routing report](docs/ROUTING_REPORT.md#accidental-bypass)).
- Anyone on the same machine can use the `serve` port while it runs. It holds no key.
- The guard is armed after tunnel setup, so bootstrap traffic (Nym API, gateway connection) is not restricted by it. If the gateway connection drops, reconnecting is refused and the process must be restarted; `watch` does that by itself, `serve` does not.
- The browser policy allows any `wss:` host because the gateway is chosen at run time, so it blocks direct HTTPS RPC but not a deliberately written direct WebSocket. It also allows `api.ipify.org`, which the "Compare source IP" button asks directly on purpose.
- The mix-fetch exit node sees which RPC host is contacted. TLS to the RPC host is end to end inside the tunnel.
- Unaudited hackathon software.

## AI disclosure

Code, tests and documents were written with an AI coding assistant (Claude). Measurements come from real runs: `scripts/report.mjs` and the logs in `docs/`.

MIT licence. Built on Apache-2.0 Nym SDK packages and MIT `viem`.
