# Mixguard

A fail-closed way for BNB Chain agents and dApps to talk to RPC nodes over the [Nym mixnet](https://nym.com).

An RPC provider normally sees your IP address next to the wallets you ask about. Mixguard sends JSON-RPC through the mixnet (`@nymproject/mix-fetch`), and makes an accidental clearnet request fail loudly instead of succeeding quietly.

## What is in the box

| Part | File | What it does |
|---|---|---|
| Transport | `src/transport.mjs` | HTTPS-only JSON-RPC with endpoint failover and timeouts. It has no default `fetch`, so it cannot fall back to clearnet. |
| Node guard | `src/guard.mjs` | After the tunnel is up, refuses and records new TCP connections, DNS lookups and UDP sends, except to `*.nymtech.net`. |
| Browser guard | `web/index.html` | A Content-Security-Policy that leaves the RPC hosts out of `connect-src`. |
| BNB calls | `src/bnb.mjs` | Block, BNB balance and token balances in one Multicall3 call; relay of an already signed transaction. |
| Agent | `bin/mixguard.mjs` | `status`, `watch` and `broadcast` on BSC, BSC testnet and opBNB. |

## Run

Node 22 or later.

```sh
npm install
npm test                 # offline, no network
node bin/mixguard.mjs status bsc-testnet 0x000000000000000000000000000000000000dEaD
node bin/mixguard.mjs watch bsc <address>
npm run build && npx --yes serve web     # browser demo
npm run report           # re-measures and writes docs/measurements.json
```

In our runs the tunnel opened in about 10 seconds, a first request to a host took 9 to 32 seconds, repeats about 1 to 4 seconds, and with some exit nodes requests timed out. This suits wallet monitoring and broadcasting, not trading.

## Routing and measurements

See [docs/ROUTING_REPORT.md](docs/ROUTING_REPORT.md): every outbound flow, the IP comparison, bypass checks and latency.

## Limits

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
