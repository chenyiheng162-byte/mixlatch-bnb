# Mixguard

A fail-closed way for BNB Chain agents and dApps to talk to RPC nodes over the [Nym mixnet](https://nym.com).

[Web demo](https://chenyiheng162-byte.github.io/mixguard-bnb/) · [Routing report](docs/ROUTING_REPORT.md)

An RPC provider normally sees your IP address next to the wallets you ask about. Mixguard sends JSON-RPC through the mixnet (`@nymproject/mix-fetch`), and makes an accidental clearnet request fail loudly instead of succeeding quietly.

## What is in the box

| Part | File | What it does |
|---|---|---|
| Transport | `src/transport.mjs` | HTTPS-only JSON-RPC with endpoint failover and timeouts. It has no default `fetch`, so it cannot fall back to clearnet. |
| Node guard | `src/guard.mjs` | After the tunnel is up, refuses and records new TCP connections, DNS lookups and UDP sends, except to `*.nymtech.net`. |
| Browser guard | `web/index.html` | A Content-Security-Policy that leaves the RPC hosts out of `connect-src`. |
| BNB calls | `src/bnb.mjs` | Block, BNB balance and token balances in one Multicall3 call; relay of an already signed transaction and waiting for its receipt. |
| Agent | `bin/mixguard.mjs` | `status`, `watch` and `broadcast` on BSC, BSC testnet and opBNB. |

## Run

Node 22 or later.

```sh
npm install
npm test                 # offline, no network
node bin/mixguard.mjs status bsc-testnet 0x000000000000000000000000000000000000dEaD
node bin/mixguard.mjs watch bsc <address>
node bin/mixguard.mjs broadcast bsc-testnet <signed raw tx>   # sends, then waits for the block
node scripts/testnet-tx.mjs new          # throwaway testnet key in ~/.config/mixguard-testnet/; fund it with tBNB
node scripts/testnet-tx.mjs 0            # signs a 0-value self-transfer offline (argument: nonce)
npm run build && npx --yes serve web     # browser demo
npm run report           # re-measures and writes docs/measurements.json
```

In our runs the tunnel opened in about 10 seconds, a first request to a host took from 8 to over 40 seconds, repeats about 1 to 4 seconds, and with some exit nodes requests timed out. This suits wallet monitoring and broadcasting, not trading.

## Relay, measured once on testnet

A signed BSC testnet transaction went out through the mixnet and was mined: [`0x7655da0f…fe0c`](https://testnet.bscscan.com/tx/0x7655da0fea3081d4deb0769a78097b72dcb74440730bd2edac1c0f6584affe0c), block 150197474. The node's reply took 9.3 s and the receipt was in hand 14.5 s after the send started, both over the mixnet and not counting tunnel setup. Details and what did not go through the mixnet: [routing report](docs/ROUTING_REPORT.md#transaction-relay-on-bsc-testnet).

If the node takes a transaction but its reply is lost, the retry gets "already known" or "nonce too low". Mixguard treats that as sent (for "nonce too low", only if a receipt for this exact hash exists). That path is covered by unit tests; it did not occur in the testnet run.

## Routing and measurements

See [docs/ROUTING_REPORT.md](docs/ROUTING_REPORT.md): every outbound flow, the IP comparison, bypass checks and latency.

## Limits

- Transaction relay has been run once, on BSC testnet with a 0-value transfer. It has not been run on mainnet or opBNB.
- Hides the network address only. Wallet addresses, calldata and transactions are still visible to the RPC node and on chain.
- Repeated queries for the same address can be linked to each other regardless of IP.
- Unix domain socket and named pipe connections are not blocked by the Node guard.
- The Node guard patches `net`, `dns.lookup` and `dgram` inside one process. It does not cover `dns.resolve*`, native addons or child processes, and it is not an operating-system firewall.
- The guard is armed after tunnel setup, so bootstrap traffic (Nym API, gateway connection) is not restricted by it. If the gateway connection drops, reconnecting is refused and the process must be restarted.
- The browser policy allows any `wss:` host because the gateway is chosen at run time, so it blocks direct HTTPS RPC but not a deliberately written direct WebSocket.
- The mix-fetch exit node sees which RPC host is contacted. TLS to the RPC host is end to end inside the tunnel.
- Unaudited hackathon software.

## AI disclosure

Code, tests and documents were written with an AI coding assistant (Claude). Measurements come from real runs of `scripts/report.mjs`.

MIT licence. Built on Apache-2.0 Nym SDK packages and MIT `viem`.
