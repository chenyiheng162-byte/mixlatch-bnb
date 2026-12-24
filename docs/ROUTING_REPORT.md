# Routing report

Run at 2026-12-23T20:36:07.727Z, Node v26.15.1, one machine, one tunnel, no HTTP proxy variables set. Raw data: [measurements.json](measurements.json). Re-run with `npm run report`, and `npm run bypass` for the bypass table.

## Outbound flows

| Flow | Route | Why / who sees your IP |
|---|---|---|
| JSON-RPC to BSC, BSC testnet, opBNB (reads including nonce and gas price, signed-transaction relay, receipt polling) | mixnet | RPC node sees the exit IP |
| DNS for RPC hosts | mixnet (DNS over HTTPS inside the tunnel, by the Nym SDK) | A public resolver sees the RPC host name coming from the exit IP. We keep the SDK defaults; the packaged WASM lists Quad9 (`9.9.9.9`), Cloudflare (`1.1.1.1`) and Google (`8.8.8.8`) |
| IP echo used by this report, second half of the comparison | mixnet | `api.ipify.org` sees the exit IP |
| Nym API (`validator.nymtech.net:443`) for topology | clearnet | Needed to find gateways before a tunnel exists. The Nym API sees your IP. |
| WebSocket to the entry gateway (`gateway12.lunardao.net:9001` in this run) | clearnet | This is the first hop of the mixnet. The gateway sees your IP, not the destination. |
| Direct RPC and echo requests made by this report before the tunnel | clearnet | Baselines for the IP and latency comparison only. The agent and demo do not make them. |
| Nym topology refresh (`validator.nymtech.net:443`) while the tunnel is up | clearnet | The guard lets `*.nymtech.net` through. Not seen in this run's socket table; the watch run below made it about every five minutes. |
| Programs talking to `mixlatch serve` | loopback | Does not leave the machine; what is forwarded goes through the mixnet. |
| Loading the web demo (static files) | clearnet | The web host sees your IP. |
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

The guard stopped 14 of 17. The last three rows are what an in-process guard does not catch: Unix sockets are left open on purpose (they stay on the machine, though a local proxy behind one would not), and the other two used something obtained before the guard existed. Code that reaches into Node internals is not tested. There is no operating-system isolation mode and no packet capture.

- The measurement run also tries `fetch`, a raw socket, `dns.lookup` and `node:https` with the tunnel up: all four were refused (`blocked` in [measurements.json](measurements.json)).
- Browser demo: a direct `fetch` to the BSC testnet RPC is refused by the Content-Security-Policy ("Try a clearnet bypass" button).
- Unit tests also cover named imports of the DNS functions and native addons (`npm test`).

## Latency (milliseconds)

Tunnel setup: 10476 ms. These are the requests the product makes: the Multicall3 `eth_call` behind `status`, `watch` and the web demo, and the receipt poll of a relay.

| Flow | Host | Direct, median | Mixnet, first request to host | Mixnet, median of repeats | Mixnet, slowest repeat | Mixnet succeeded |
|---|---|---|---|---|---|---|
| eth_call, BSC testnet | bsc-testnet-dataseed.bnbchain.org | 186 | 7490 | 1892 | 2288 | 10/10 |
| eth_call, BSC mainnet | bsc-dataseed.bnbchain.org | 179 | 9556 | 1903 | 3791 | 10/10 |
| eth_call, opBNB | opbnb-mainnet-rpc.bnbchain.org | 189 | 14526 | 1862 | 3682 | 10/10 |
| eth_getTransactionReceipt, BSC testnet | bsc-testnet-dataseed.bnbchain.org | 185 | (host already contacted) | 1044 | 2903 | 10/10 |

Repeats are requests 2 to 10, and all 10 for the receipt flow. First contact is slow because DNS, TCP and TLS all cross the mixnet. `eth_sendRawTransaction` is not in the table: repeating it needs newly signed transactions, so it only has the relay runs below.

This is one tunnel with one exit, and exits vary a lot. A run of the same script a few minutes earlier, on a heavily loaded machine, got 2 of 12 requests through before it was cut off, the rest timing out or failing; the guard had refused nothing but the deliberate attempts. That is what the timeouts, endpoint failover and tunnel rebuild are for.

## End to end on BNB Chain

- Node: `walletStatus` on BSC testnet through the mixnet returned chain id 97, block 150216994 in 1812 ms.
- Local RPC: an ordinary viem client made 11 kinds of read through `mixlatch serve`, all answered, no clearnet attempt ([serve-run.txt](serve-run.txt)). The first took 6255 ms. `eth_getLogs` took 11756 ms: the official node answered "limit exceeded" and the next endpoint served it.
- Command line: see [cli-run.txt](cli-run.txt).
- Browser: the same check in the web demo returned chain id 97, block 150240520; the RPC call took 15907 ms after tunnel setup, and the page reported success 35 s after the click (the run recorded in the pitch video). Several earlier attempts that afternoon failed, either opening the tunnel or on the first request (`operation timed out`), on a machine with a load average above 50 and at times above 150; load and exit quality were not separated. Nothing was sent in clear.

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

## BEP-20 read through Multicall3

`node bin/mixlatch.mjs status bsc 0x000000000000000000000000000000000000dEaD` on 2026-12-24 (BSC mainnet, read only, TCP connections not recorded): one `eth_call` to Multicall3 through the mixnet returned chain id 56, block 141200324 and the BNB, USDT and USDC balances in 26636 ms, the first request of its tunnel; the guard refused no connection ([bep20-read-run.txt](bep20-read-run.txt)).
