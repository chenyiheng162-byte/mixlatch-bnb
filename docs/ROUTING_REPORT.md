# Routing report

Run at 2026-12-23T17:36:54.736Z, Node v26.15.1, one machine, one tunnel, no HTTP proxy variables set. Raw data: [measurements.json](measurements.json). Re-run with `npm run report`.

## Outbound flows

| Flow | Route | Why / who sees your IP |
|---|---|---|
| JSON-RPC to BSC, BSC testnet, opBNB (reads, signed-transaction relay, receipt polling) | mixnet | RPC node sees the exit IP |
| DNS for RPC hosts | mixnet (resolved inside the tunnel by the Nym SDK) | |
| IP echo used by this report | mixnet | |
| Nym API (`validator.nymtech.net:443`) for topology | clearnet | Needed to find gateways before a tunnel exists. The Nym API sees your IP. |
| WebSocket to the entry gateway (`ch2.oceanus-nym-vpn-exit.ch:9001` in this run) | clearnet | This is the first hop of the mixnet. The gateway sees your IP, not the destination. |
| Direct RPC and echo requests made by this report before the tunnel | clearnet | Baselines for the IP and latency comparison only. The agent and demo do not make them. |
| Loading the web demo (static files) | clearnet | The web host sees your IP. |

### TCP connections actually opened

Recorded with the Node `net.client.socket` diagnostics channel over the whole run:

| Phase | Host | Connections |
|---|---|---|
| baseline | api.ipify.org:443 | 1 |
| baseline | bsc-testnet-dataseed.bnbchain.org:443 | 1 |
| baseline | bsc-dataseed.bnbchain.org:443 | 1 |
| baseline | opbnb-mainnet-rpc.bnbchain.org:443 | 1 |
| setup | validator.nymtech.net:443 | 3 |
| setup | ch2.oceanus-nym-vpn-exit.ch:9001 | 2 |

No connection was opened in the `app` phase (after the tunnel came up and the guard was armed). Limits of this check: it sees new TCP connections of the main thread only, not UDP, reused sockets or worker threads, and it is not a packet capture.

## Source IP

| Path | Seen by api.ipify.org |
|---|---|
| Direct | 203.0.113.7 (documentation address; real value withheld) |
| Through the mixnet | 92.223.x.x |

Result: the two addresses differ.

## Accidental bypass

After arming the guard, the report deliberately tries to go around the mixnet:

| Attempt | Result |
|---|---|
| global fetch | blocked: `mixguard: blocked clearnet tcp to bsc-dataseed.bnbchain.org:443` |
| raw TCP socket | blocked: `mixguard: blocked clearnet tcp to 192.0.2.1:443` |
| dns.lookup | blocked: `mixguard: blocked clearnet dns to example.com` |
| node:https | blocked: `mixguard: blocked clearnet tcp to api.ipify.org:443` |

- Browser demo: a direct `fetch` to the BSC testnet RPC is refused by the Content-Security-Policy ("Try a clearnet bypass" button).
- Unit tests cover `fetch`, raw sockets and both DNS lookup APIs (`npm test`).

## Latency (milliseconds)

Tunnel setup: 10948 ms.

| Flow | Host | Direct, median | Mixnet, first request to host | Mixnet, median of repeats | Mixnet succeeded |
|---|---|---|---|---|---|
| BSC testnet eth_blockNumber | bsc-testnet-dataseed.bnbchain.org | 184 | 28597 | 2223 | 5/5 |
| BSC mainnet eth_gasPrice | bsc-dataseed.bnbchain.org | 179 | 25551 | 1342 | 5/5 |
| opBNB eth_blockNumber | opbnb-mainnet-rpc.bnbchain.org | 185 | 26012 | 1695 | 5/5 |

The sample is small (5 requests per path, one tunnel). First contact is slow because DNS, TCP and TLS all cross the mixnet; repeats are much faster.

An earlier exploratory run from the same machine, with a different exit, was much worse: several requests timed out after about 30 seconds, including attempts against `bsc-dataseed.bnbchain.org`. Exit quality varies, which is why the transport has timeouts and endpoint failover.

## End to end on BNB Chain

- Node: `walletStatus` on BSC testnet through the mixnet returned chain id 97, block 150193150 in 3890 ms.
- Command line: see [cli-run.txt](cli-run.txt).
- Browser: the same check in the web demo returned chain id 97, block 150198505; the RPC call took 11394 ms after tunnel setup, and the page reported success 45 s after the click (the run recorded in the pitch video). Another headless run at phone width the same day took 55 s in all (RPC call 23729 ms, block 150198048). One earlier attempt that day failed while opening the tunnel (`operation timed out`); nothing was sent in clear.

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

Both times start after the tunnel was already up; tunnel setup is not included. This is a single run, not a latency distribution.

What did **not** go through the mixnet: the test wallet was funded with 0.0002 tBNB by an ordinary direct transaction ([`0xe716b636…`](https://testnet.bscscan.com/tx/0xe716b636495a86fafaaa8d9b8e86a591a7e71d49b1c301f838ba8256cafdd790)), which also links the two test wallets on chain, and after the run we looked the transaction up with a direct RPC query to confirm it independently. The Node run above did not record TCP sockets; the socket table earlier in this report comes from the measurement run, which only reads.
