# Routing report

Run at 2026-12-23T20:36:07.727Z, Node v26.15.1, one machine, one tunnel, no HTTP proxy variables set. Raw data: [measurements.json](measurements.json). The [latency](#latency-milliseconds) tables come from a later set of runs, with their own raw files. Re-run with `npm run report`, and `npm run bypass` for the bypass table.

## Outbound flows

| Flow | Route | Why / who sees your IP |
|---|---|---|
| JSON-RPC to BSC, BSC testnet, opBNB (reads including nonce and gas price, signed-transaction relay, receipt polling) | mixnet | RPC node sees the exit IP |
| Agent registration: sponsor check and send to MegaFuel (`bsc-megafuel-testnet.nodereal.io`), receipt from a BSC testnet node | mixnet | The sponsor sees the exit IP, the new address and the public agent description |
| DNS for RPC hosts | mixnet (DNS over HTTPS inside the tunnel, by the Nym SDK) | A public resolver sees the RPC host name coming from the exit IP. We keep the SDK defaults; the packaged WASM lists Quad9 (`9.9.9.9`), Cloudflare (`1.1.1.1`) and Google (`8.8.8.8`) |
| IP echo used by this report, second half of the comparison | mixnet | `api.ipify.org` sees the exit IP |
| Nym API (`validator.nymtech.net:443`) for topology | clearnet | Needed to find gateways before a tunnel exists. The Nym API sees your IP. |
| WebSocket to the entry gateway (`gateway12.lunardao.net:9001` in this run) | clearnet | This is the first hop of the mixnet. The gateway sees your IP, not the destination. |
| Direct RPC and echo requests made by this report before the tunnel | clearnet | Baselines for the IP and latency comparison only. The agent and demo do not make them. |
| Nym topology refresh (`validator.nymtech.net:443`) while the tunnel is up | clearnet | The guard lets `*.nymtech.net` through. Not seen in this run's socket table; the watch run below made it about every five minutes. |
| Programs talking to `mixlatch serve` | loopback | Does not leave the machine; what is forwarded goes through the mixnet. |
| Loading the web demo (static files, and the recording if it is shown or opened) | clearnet | The web host sees your IP. |
| Web demo, "Compare source IP" button: one request to `api.ipify.org` | clearnet, only when pressed | It is the direct half of the comparison. `api.ipify.org` sees your IP. |

### TCP connections actually opened

Recorded with the Node `net.client.socket` diagnostics channel over the whole run:

| Phase | Host | Connections |
|---|---|---|
| baseline | api.ipify.org:443 | 1 |
| baseline | bsc-testnet-dataseed.bnbchain.org:443 | 2 |
| baseline | bsc-dataseed.bnbchain.org:443 | 1 |
| baseline | opbnb-mainnet-rpc.bnbchain.org:443 | 1 |
| setup | validator.nymtech.net:443 | 3 |
| setup | gateway12.lunardao.net:9001 | 3 |

No connection was opened in the `app` phase (after the tunnel came up and the guard was armed). Limits of this check: it sees new TCP connections of the main thread only, not UDP or reused sockets, and it is not a packet capture.

## Source IP

| Path | Seen by api.ipify.org |
|---|---|
| Direct | withheld (a home connection) |
| Through the mixnet | 213.109.x.x |

Result: the two addresses differ.

To see both addresses unmasked: the web demo's "Compare source IP" button shows yours, and the [routing-check workflow](../.github/workflows/routing-check.yml) prints those of a GitHub-hosted runner in its run summary.

## Accidental bypass

`npm run bypass` tries 17 ways out, each in a fresh process, once without the guard and once with it. The target is a listener on the loopback address, and "reached" is counted by the listener, not by the code making the attempt. No tunnel or internet is involved, so anyone can repeat it. Result on macOS ([bypass.json](bypass.json)):

| Attempt | No guard | Guard armed |
|---|---|---|
| global fetch | reached | stopped |
| node:http request | reached | stopped |
| node:http2 session | reached | stopped |
| node:tls socket | reached | stopped |
| raw TCP socket | reached | stopped |
| global WebSocket | reached | stopped |
| UDP datagram | reached | stopped |
| dns.resolve4 | reached | stopped |
| dns.Resolver | reached | stopped |
| dns/promises Resolver | reached | stopped |
| worker thread | reached | stopped |
| child node process | reached | stopped |
| child curl | reached | stopped |
| synchronous child process | reached | stopped |
| Unix domain socket | reached | reached |
| spawnSync saved before arming | reached | reached |
| socket opened before arming | reached | reached |

The guard stopped 14 of 17. The last three rows are what an in-process guard does not catch: Unix sockets are left open on purpose (they stay on the machine, though a local proxy behind one would not), and the other two used something obtained before the guard existed. Code that reaches into Node internals is not tested. There is no packet capture. For isolation by the operating system see [below](#a-container-with-no-network).

- The measurement run also tries `fetch`, a raw socket, `dns.lookup` and `node:https` with the tunnel up: all four were refused (`blocked` in [measurements.json](measurements.json)).
- Browser demo: a direct `fetch` to the BSC testnet RPC is refused by the Content-Security-Policy ("Try a clearnet bypass" button).
- Unit tests also cover named imports of the DNS functions and native addons (`npm test`).

### A container with no network

`node scripts/bypass-container.mjs` makes the same 17 attempts, without the Node guard, from two Docker containers: an ordinary one as control group, and one started with `--network none` that shares only the directory of the `mixlatch serve` socket. The listeners are outside, on the host. It then makes one RPC request from the closed container through that socket, to show the way out still works; the RPC behind it is a stand-in, so no tunnel is needed. The script fails if any control attempt does not get out, or any closed one does.

It runs on every push in the [container-check workflow](https://github.com/chenyiheng162-byte/mixlatch-bnb/actions/workflows/container-check.yml), which prints the table in its summary. Started by hand, the workflow also lets a viem client in a closed container read BSC testnet through the real mixnet, then stops the tunnel and expects the same client to fail.

Result on a GitHub-hosted runner ([run](https://github.com/chenyiheng162-byte/mixlatch-bnb/actions/runs/51652333638), [bypass-container.json](bypass-container.json)): all 17 attempts got out of the ordinary container, none out of the closed one, and the RPC request through the socket was answered.

What this does not cover: a container escape, and anything the agent encodes into the RPC requests themselves.

## Latency (milliseconds)

Seven read-only requests, each sent 20 times per tunnel, every tunnel in its own process:

```sh
npm run report -- --rounds 3              # writes one raw file per tunnel to docs/latency/
node scripts/latency-summary.mjs --write  # recomputes the block below from all files there
```

<!-- latency:start (generated by scripts/latency-summary.mjs) -->
14 tunnels tried, 6 came up, 6 different exit addresses. Mixnet requests: 821 succeeded of 834 attempted (98.4%); 1960 were planned.

| Round (start, UTC) | Exit service (IPR, first 8) | Exit address | Entry gateway | Tunnel setup ms | Succeeded / attempted / planned | How it ended | Load average |
|---|---|---|---|---|---|---|---|
| 2026-12-24T11:27:04 | - | - | nym-exit.nl-18.silentriver.foo:9001 | - | 0 / 0 / 140 | tunnel failed: operation timed out | 54 |
| 2026-12-24T11:30:13 | - | - | nym-exit.openstake.net:9001 | - | 0 / 0 / 140 | tunnel failed: operation timed out | 44 |
| 2026-12-24T11:34:36 | - | - | nym-exit.node10.supermeia.com:9001 | - | 0 / 0 / 140 | tunnel failed: operation timed out | 48 |
| 2026-12-24T11:37:53 | - | - | nym-exit.ro-9.lunardao.net:9001 | - | 0 / 0 / 140 | tunnel failed: operation timed out | 36 |
| 2026-12-24T11:41:15 | - | - | gw-de-05.nym.aethergate.org:9001 | - | 0 / 0 / 140 | tunnel failed: operation timed out | 37 |
| 2026-12-24T11:44:40 | - | - | exit-node.finland-17.nym.cat:9001 | - | 0 / 0 / 140 | tunnel failed: operation timed out | 43 |
| 2026-12-24T11:51:31 | - | - | nym-exit.ua26.bhsysmx.st:9001 | - | 0 / 0 / 140 | tunnel failed: operation timed out | 47 |
| 2026-12-24T12:09:01 | - | - | pulse9.nymgateway.com:9001 | - | 0 / 0 / 140 | tunnel failed: operation timed out | 44 |
| 2026-12-24T12:11:54 | 5feSWNcu | 128.127.180.203 | exits-nl-22.aurorasky.org:9001 | 14696 | 139 / 140 / 140 | complete | 52 |
| 2026-12-24T12:19:46 | DQHV2pq2 | 193.24.209.226 | nym-exit.ca01.bhsysmx.st:9001 | 10532 | 140 / 140 / 140 | complete | 40 |
| 2026-12-24T12:26:56 | Ff7wZcwW | 195.35.2.96 | stake-04.turquoiselab.io:9001 | 8053 | 139 / 140 / 140 | complete | 35 |
| 2026-12-24T13:28:15 | FvDLYdUt | 185.246.188.215 | nym-exit.hr0.bhsysmx.st:9001 | 10479 | 140 / 140 / 140 | complete | 26 |
| 2026-12-24T13:33:07 | 4ofMGjW3 | 128.127.180.195 | mix-fsf.testnet25.capetown:9001 | 27720 | 123 / 134 / 140 | stopped after 10 failed requests in a row | 29 |
| 2026-12-24T13:48:54 | Ar1ZRj2J | 38.7.216.253 | muskrat.jeffrichards.io:9001 | 10106 | 140 / 140 / 140 | complete | 31 |

| Flow | Host | Direct median ms | Mixnet median ms | Mixnet p95 ms | Mixnet succeeded |
|---|---|---|---|---|---|
| BSC testnet eth_call (wallet status) | bsc-testnet-dataseed.bnbchain.org | 179 | 2865 | 12227 | 118/120 (98.3%) |
| BSC mainnet eth_call (wallet status) | bsc-dataseed.bnbchain.org | 174 | 2941 | 14873 | 115/119 (96.6%) |
| opBNB eth_call (wallet status) | opbnb-mainnet-rpc.bnbchain.org | 179 | 2970 | 13824 | 118/119 (99.2%) |
| BSC testnet eth_getTransactionCount (signing preflight) | bsc-testnet-dataseed.bnbchain.org | 179 | 1388 | 3578 | 118/119 (99.2%) |
| BSC testnet eth_getTransactionReceipt | bsc-testnet-dataseed.bnbchain.org | 178 | 1309 | 3136 | 118/119 (99.2%) |
| BSC testnet eth_gasPrice | bsc-testnet-dataseed.bnbchain.org | 177 | 1412 | 3641 | 117/119 (98.3%) |
| BSC testnet eth_getLogs (latest block) | bsc-testnet-rpc.publicnode.com | 195 | 1318 | 16404 | 117/119 (98.3%) |

Median mixnet ms per tunnel, to show how much the exit matters:

| Flow | 128.127.180.203 (12:11) | 193.24.209.226 (12:19) | 195.35.2.96 (12:26) | 185.246.188.215 (13:28) | 128.127.180.195 (13:33) | 38.7.216.253 (13:48) |
|---|---|---|---|---|---|---|
| BSC testnet eth_call (wallet status) | 2777 | 2666 | 3585 | 2013 | 3307 | 2579 |
| BSC mainnet eth_call (wallet status) | 3300 | 2411 | 3865 | 2243 | 3749 | 2852 |
| opBNB eth_call (wallet status) | 2675 | 3279 | 3506 | 2056 | 3549 | 2684 |
| BSC testnet eth_getTransactionCount (signing preflight) | 1341 | 1319 | 1758 | 1028 | 1877 | 1282 |
| BSC testnet eth_getTransactionReceipt | 1525 | 1109 | 1431 | 1073 | 1543 | 1307 |
| BSC testnet eth_gasPrice | 1486 | 1351 | 2133 | 1071 | 1551 | 1307 |
| BSC testnet eth_getLogs (latest block) | 1314 | 1168 | 1504 | 919 | 1810 | 1423 |
<!-- latency:end -->

How to read it:

- Every file in [`latency/`](latency/) is counted, including rounds whose tunnel never came up. Success is over attempted requests; a round with no tunnel attempted none and shows in the first table.
- Median and p95 are over successful mixnet requests, including each host's slow first request (DNS, TCP and TLS all cross the mixnet). p95 is nearest-rank. Requests time out after 45 s; a round stops after 10 failures in a row or after 15 minutes of requests.
- A new round means a new tunnel. The exit service is chosen by the Nym client, not by us; "Exit address" is what `api.ipify.org` saw through it.
- "Direct" means without the mixnet, over the machine's normal route, which had a commercial VPN running. It is not a measurement of a bare home line.
- The failed requests: 11 of the 13 are one exit that went silent near the end of its round (10 timeouts in a row ended it). The rest are "operation was canceled", which the product answers with a retry; these runs do not retry.
- All from one machine on 2026-12-24 (UTC) with a load average of 26 to 54 (column "Load average") on 18 cores, so these are not best-case numbers. The first eight tunnels all failed to open and the next six all opened; we did not separate load, VPN and mixnet as causes.
- Kept apart: three more tunnels (12:59 to 13:27) ran by mistake with Node's HTTP proxy variables set, so they went through a local proxy and are not comparable. They succeeded 304 of 322 times over three other exits; one of those exits accounts for all 18 failures. Raw files: [`latency-local-proxy/`](latency-local-proxy/). `--rounds` now clears those variables itself.
- Not counted: short development smoke tests with 2 requests per flow and a few tunnel-only probes made while finding out why tunnels were failing.
- `eth_sendRawTransaction` is not here: these runs are read-only. Relay times are in the sections below.

`npm run report` without `--rounds` still writes the single-tunnel [measurements.json](measurements.json) that the sections above on connections and source IP refer to.

## End to end on BNB Chain

- Node: `walletStatus` on BSC testnet through the mixnet returned chain id 97, block 150216994 in 1812 ms.
- Local RPC: an ordinary viem client made 11 kinds of read through `mixlatch serve`, all answered, no clearnet attempt ([serve-run.txt](serve-run.txt)). The first took 6255 ms. `eth_getLogs` took 11756 ms: the official node answered "limit exceeded" and the next endpoint served it.
- Command line: see [cli-run.txt](cli-run.txt).
- Browser: the same check in the web demo returned chain id 97, block 150240520; the RPC call took 15907 ms after tunnel setup, and the page reported success 35 s after the click. Several earlier attempts that afternoon failed, either opening the tunnel or on the first request (`operation timed out`), on a machine with a load average above 50 and at times above 150; load and exit quality were not separated. Nothing was sent in clear.

## The official MCP server

`scripts/mcp-check.mjs` started `@bnb-chain/mcp` 1.6.0 from npm, unmodified, through `examples/bnb-mcp.mjs` and called its tools over MCP. Of three runs in a row from one busy home machine on 2026-12-24, two passed every check and one failed: its exit went silent after the first answers, and the server reported errors instead of data ([raw results](mcp/), run 2; the runs differ only in the wording of one check). In the recorded run ([run 3](mcp/3.json)):

- the hash of BSC block 90000000, the USDT symbol and the BSC testnet chain id equal what a separate clearnet client got;
- a question about Ethereum was refused, because that RPC is not a BNB Chain address;
- the only remote address the operating system listed for the server process was `89.58.44.114:9001`, the entry gateway.

It is slow: 13 to 28 s per tool call, since one call can need several requests. An exit can also open a tunnel and then answer nothing, which happened in an earlier try; the example now asks one question first and changes tunnel if there is no answer. A tunnel that dies later is not replaced: calls fail and the server has to be restarted.

## Watch run and a cut gateway

`mixlatch watch bsc-testnet` ran for 34 minutes on 2026-12-23 with [`scripts/watch-probe.mjs`](../scripts/watch-probe.mjs) preloaded, which logs every TCP connection and, 8 minutes after start, destroys the gateway connections. Raw log: [watch-run.txt](watch-run.txt). The numbers below come from `node scripts/watch-summary.mjs`.

| Item | Value |
|---|---|
| Polls | 28 succeeded, 2 failed (both after the cut) |
| Tunnels opened | 2 (the original and one rebuild) |
| Successful poll, median and slowest | 2332 ms, 13293 ms |
| Failed request attempts | 10 |
| TCP connections to anything but the Nym API and the gateway | 0 |
| Clearnet attempts refused by the guard | 0 |

Recovery is slow: the gateway was cut at 20:46:22, the process gave up after two failed polls at 20:55:37 (each poll is four attempts of 60 s), and the new tunnel was up at 20:55:55. About nine and a half minutes passed without a successful poll because of the cut. Nothing was sent in clear in that time. This is one short run with one simulated failure, not evidence of long-term stability.

## Transaction relay on BSC testnet

One signed transaction was broadcast through the mixnet and mined. It is a transfer of 0 tBNB from a throwaway test wallet to itself, signed offline by `scripts/testnet-tx.mjs` (nonce 0 for a new wallet, gas price fixed at 0.1 gwei, so signing made no network call). Log: [broadcast-run.txt](broadcast-run.txt).

| Item | Value |
|---|---|
| Transaction | [`0x7655da0fea3081d4deb0769a78097b72dcb74440730bd2edac1c0f6584affe0c`](https://testnet.bscscan.com/tx/0x7655da0fea3081d4deb0769a78097b72dcb74440730bd2edac1c0f6584affe0c) |
| Block | 150197474 (2026-12-23T18:11:32Z), status success, 21000 gas |
| `eth_sendRawTransaction` reply through the mixnet | 9264 ms |
| Receipt obtained through the mixnet, counted from the start of the send | 14487 ms |
| RPC host | bsc-testnet-dataseed.bnbchain.org |
| Entry gateway in this run | nym-exit-fr01.hermes-stakepool.de:9001 |
| Clearnet connections refused by the guard | 0 |

Both times start after the tunnel was already up; tunnel setup is not included. This is a single run, not a latency distribution; three more relays are in the next section.

What did **not** go through the mixnet: the test wallet was funded with 0.0002 tBNB by an ordinary direct transaction ([`0xe716b636…`](https://testnet.bscscan.com/tx/0xe716b636495a86fafaaa8d9b8e86a591a7e71d49b1c301f838ba8256cafdd790)), which also links the two test wallets on chain, and after the run we looked the transaction up with a direct RPC query to confirm it independently. The Node run above did not record TCP sockets; the socket table earlier in this report comes from the measurement run, which only reads.

## Sign and relay in one run

[`examples/sign-and-relay.mjs`](../examples/sign-and-relay.mjs) closes the typed-nonce gap: it reads the chain id, nonce, gas price and balance through the mixnet, signs on the machine, relays the transaction and polls for the receipt, all in one process. It was run three times on 2026-12-24; each run succeeded on its first tunnel ([sign-relay-run.txt](sign-relay-run.txt)). All are transfers from the throwaway wallet to itself, 21000 gas, status success.

| Item | Run 1 | Run 2 | Run 3 |
|---|---|---|---|
| Transaction | [`0x316f3fdb…348b`](https://testnet.bscscan.com/tx/0x316f3fdbdd19193964b9cb1b048b713136899b46a778dc639821ab813f87348b) | [`0x7d42b7dd…2844`](https://testnet.bscscan.com/tx/0x7d42b7dd8ad7a93b2d171e97c6d2035b034147153161db5e481645f6911d2844) | [`0x0159c156…aebf`](https://testnet.bscscan.com/tx/0x0159c156b455e9cf2971d325d14646d0e0feb2090ecc53eafdbadf71e8d4aebf) |
| Value, nonce | 0 tBNB, 1 | 0.00001 tBNB, 2 | 0.00001 tBNB, 3 |
| Block | 150327072 (10:25:02Z) | 150327514 (10:28:23Z) | 150327675 (10:29:36Z) |
| Four reads sent side by side, fastest and slowest | 13547, 20018 ms | 8114, 13552 ms | 19279, 31146 ms |
| `eth_sendRawTransaction` reply | 3210 ms | 1258 ms | 1432 ms |
| `eth_getTransactionReceipt`, one request | 1556 ms | 1095 ms | 1410 ms |
| Entry gateway | nym-exit-quwi.bwnym.xyz:9001 | nym-exit.ua14.bhsysmx.st:9001 | exit-node.finland-21.nym.cat:9001 |
| TCP connections before the guard was armed | not recorded | 5, all to a local HTTP proxy | validator.nymtech.net:443 (3), entry gateway (2) |
| TCP connections after the guard was armed | not recorded | 0 | 0 |
| Clearnet attempts refused by the guard | 0 | 0 | 0 |

The RPC host was bsc-testnet-dataseed.bnbchain.org each time. Run 3 is the one to repeat; it clears the proxy variables so that the log shows real destinations:

```sh
env -u http_proxy -u https_proxy -u HTTP_PROXY -u HTTPS_PROXY -u NODE_USE_ENV_PROXY \
  node --import ./scripts/watch-probe.mjs examples/sign-and-relay.mjs --value 0.00001
```

Run 2 was made in a shell that had Node's proxy variables set, so tunnel setup went through a local proxy and its log cannot show the hosts behind it. We did not check those variables for run 1. The connection log has the limits given [above](#tcp-connections-actually-opened).

What did **not** go through the mixnet: the wallet's balance and nonce were looked up with direct queries before run 1 and between the runs, and each transaction was confirmed afterwards with a direct query to a second public node (bsc-testnet-rpc.publicnode.com).

An earlier run with an empty wallet stopped before signing, as it should ([sign-reads-run.txt](sign-reads-run.txt)).

## Relay from the web page

The demo's "Relay through mixnet" box was driven in headless Chrome with [`scripts/web-relay.mjs`](../scripts/web-relay.mjs) on 2026-12-24 ([web-relay-run.txt](web-relay-run.txt)). The bytes pasted were those of run 3 above, already mined, so these are replays: the node's answer through the mixnet was followed by the receipt for the same hash.

| Run | What happened | Page result |
|---|---|---|
| 1 | Silent exit: all four send attempts timed out. The page did not yet change tunnels by itself | "Not confirmed" after 251 s |
| 2 | New tunnel after a reload by hand | Block shown 42 s after the click |
| 3 | Current page | Block shown after 28 s |
| 4 | Current page, first tunnel made to fail on purpose by the test | Page moved to tunnel 2 by itself, block shown after 30 s |
| 5 | Current page, separate fresh clone, nothing made to fail | Tunnel 1 did not open, tunnel 2 got no answer, tunnel 3 showed the block; 251 s after the click |

A new transaction followed: a zero-value self-transfer signed by a script and pasted into the page served locally, [`0xc2f0ec83…0746`](https://testnet.bscscan.com/tx/0xc2f0ec830e3a4af047bb1bd261af6fc1d4c409559c4346d741c3fff39c6f0746), in block 150357996 27 s after the click. Its nonce was looked up beforehand over a direct connection. A transaction signed for chain 56 and a legacy one without a chain id were refused with no tunnel opened. When the node rejects a transaction, the page says so instead of "may have been sent". [`test/web.test.mjs`](../test/web.test.mjs) runs the page's own script against a scripted mixnet for all of these cases.

The demo video replays that transaction from the published page (9 s, on a tunnel that was already open). The four takes just before the one shown failed at the first wallet check after three tunnels each, 311 to 444 s after the click, on a busy machine with a commercial VPN; load, VPN and mixnet were not separated.

## Agent registration, gas paid by a sponsor

`examples/register-agent.mjs` and the demo's "Register a test agent" button send an ERC-8004 `register` call to the registry `0x8004A818BFB912233c491871b3d84c89A494BD9e` on BSC testnet at gas price 0, through the MegaFuel paymaster. Pressed on a local copy of the page on 25 December 2026, the button registered agent 3447 in [block 150461199](https://testnet.bscscan.com/tx/0x19e4fa1e251be01d5d596ed0dee9725c206d37f944996f2687483b35008ba520), 52 s after the click. The Node guard blocked nothing during the dry run, because nothing tried to leave another way ([log](agent-run.txt)).

## Wallet check from clean machines

The page published at that time, which tried one tunnel after another, opened by headless Chrome on GitHub-hosted Linux runners, one press of "Check through mixnet" per visit. Four runners, five visits each, 2026-12-24 16:43 to 16:47 UTC. Raw results: [web-check-2026-12-24.json](web-check-2026-12-24.json), [run](https://github.com/chenyiheng162-byte/mixlatch-bnb/actions/runs/51627392391).

| Visits | Answered | Median | Fastest | Slowest | First tunnel was enough |
|---|---|---|---|---|---|
| 20 | 20 | 14 s | 11 s | 141 s | 18 |

This is one window of four minutes from one hosting network, so it does not say how often the page works everywhere. On our own busy machine, with a VPN running, 8 of the 16 visits we let run to the end on the same day got an answer. The same run also tried a version that gives up on a tunnel sooner and tries up to five: 19 of 20 answered. It was not better, so it is not used.

To repeat it: fork the repository, enable Actions and start the `web-check` workflow, or run `node scripts/web-check.mjs 5 out.json` with Chrome installed.

## Networks that block the gateways

The entry gateway is reached by WebSocket on a port of its own: on 2026-12-24 all 589 nodes that listed a secure WebSocket port in the Nym directory listed 9001. A network that lets only ordinary web ports through can load the page and the directory, but no tunnel opens. We **simulated** this in headless Chrome on one machine by sending every host except the page (and, in the first two rows, the directory) to a dead address with `--host-resolver-rules`, one run each:

| Simulated network | Time until the page gave up, six tunnels | What it says |
|---|---|---|
| Gateways refuse the connection | 23 s | Could not connect to an entry gateway, port 9001 may be blocked |
| Gateways never answer | 190 s | After 30 s: slower than usual, port 9001 may be blocked, link to the recording. At the end: the last tunnel did not open in time, port 9001 may be blocked |
| Directory blocked too | 1 s | Could not reach the Nym directory |

In all three the page ends with the [recorded run](https://chenyiheng162-byte.github.io/mixlatch-bnb/pitch.mp4) under the message, and the request is not sent any other way.

## BEP-20 read through Multicall3

`node bin/mixlatch.mjs status bsc 0x000000000000000000000000000000000000dEaD` on 2026-12-24 (BSC mainnet, read only, TCP connections not recorded): one `eth_call` to Multicall3 through the mixnet returned chain id 56, block 141200324 and the BNB, USDT and USDC balances in 26636 ms, the first request of its tunnel; the guard refused no connection ([bep20-read-run.txt](bep20-read-run.txt)).

## Web page: one tunnel after another, or a second one beside a slow one

Both versions of the page, served locally on GitHub-hosted runners, taking turns, one press of "Check through mixnet" per visit, 2026-12-24. "old" tries one tunnel after another; "new" is the page now published, except that it has since been given messages and a recording for tunnels that are slow or do not open. Raw results: [web-race/](web-race/), [run](https://github.com/chenyiheng162-byte/mixlatch-bnb/actions/runs/51646348890). Repeat the table with `node scripts/web-race.mjs summary docs/web-race/*.json`.

| Page | Visits counted | Got an answer | Median wait, a failed visit counting as endless | Over 60 s or no answer | Slowest | Answered by a later tunnel | Failed visits gave up after | Direct request not refused | Check broke |
|---|---|---|---|---|---|---|---|---|---|
| old | 20 | 20 (100%) | 18.5 s | 5 | 145 s | not comparable | - | 0 | 0 |
| new | 20 | 20 (100%) | 19.5 s | 0 | 38 s | 6 | - | 0 | 0 |

Rule set before the run: met. With about 20 visits a side, a small difference can be chance.
