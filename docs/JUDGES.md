# Mixlatch: judge brief

**Mixlatch sends BNB Chain RPC requests through the Nym mixnet. If the mixnet fails, the request fails: there is no clearnet fallback.**

[Web demo](https://chenyiheng162-byte.github.io/mixlatch-bnb/) · [80-second recording](https://chenyiheng162-byte.github.io/mixlatch-bnb/pitch.mp4) · [Routing report](ROUTING_REPORT.md) · [Source](https://github.com/chenyiheng162-byte/mixlatch-bnb)

**The problem.** An RPC provider normally sees your IP address next to the wallets you ask about. With Mixlatch it sees a mixnet exit's address. Only the network path is protected: wallet addresses and transactions stay visible to the RPC node and on chain.

## Check it, no wallet

1. Open the web demo and wait for "Ready. No tunnel yet."
2. Press **Try a clearnet bypass**. "Blocked" means the browser refused a direct request.
3. Press **Check through mixnet**. Allow a few minutes. A good run ends with "Success", a block and a balance.
4. Press **Register a test agent**. It uses the tunnel that is already open. The page makes a throwaway key and registers an ERC-8004 agent identity on BSC testnet; the MegaFuel sponsor pays the gas. You get the agent id and the transaction. Pressed on a local copy of the page on 25 December 2026, the button registered agent 3447 in [block 150461199](https://testnet.bscscan.com/tx/0x19e4fa1e251be01d5d596ed0dee9725c206d37f944996f2687483b35008ba520), 52 s after the click.
5. **If no tunnel opens**, the page gives the likely reason and shows the recording. From 0:12 to 0:38 it has a balance read, two different IP addresses and a replayed transaction. It was recorded on an earlier version of the page, so what it says about retries (the page reloads itself, up to three tunnels) is out of date. A failed run shows that nothing falls back to clearnet, not that a read works.

On 24 December 2026 step 3 worked on 20 of 20 visits on GitHub-hosted runners (median 19.5 s, slowest 38 s). An earlier version, which tried one tunnel after another, worked on 8 of the 16 visits we let run to the end on our own busy machine with a VPN. It cannot work on a network that blocks the Nym gateways, usually on port 9001.

## By judging criterion

| Criterion | What there is |
|---|---|
| Network-flow coverage (30%) | Wallet reads, transaction relay, receipts and the DNS lookups for RPC hosts go through `@nymproject/mix-fetch`. [Every outbound flow is listed](ROUTING_REPORT.md#outbound-flows), clearnet ones with the reason. |
| Routing report (25%) | [Source IP comparison](ROUTING_REPORT.md#source-ip), [17 bypass attempts](ROUTING_REPORT.md#accidental-bypass), [latency of seven flows](ROUTING_REPORT.md#latency-milliseconds) with and without the mixnet, raw data included. |
| End to end on BNB Chain (25%) | A signed testnet transaction relayed from a local copy of the page was mined in [block 150357996](https://testnet.bscscan.com/tx/0xc2f0ec830e3a4af047bb1bd261af6fc1d4c409559c4346d741c3fff39c6f0746). Step 4 lets you make one yourself. |
| BNB stack (20%) | BSC, BSC testnet and opBNB, official dataseed nodes first. Multicall3 fetches block and balances in one round trip. ERC-8004 agent registration with gas paid by MegaFuel. The [official BNB Chain MCP server](ROUTING_REPORT.md#the-official-mcp-server), unmodified, over the mixnet. No contract of its own. |

## Limits

- 8 of 14 tunnels did not open in the Node test. Through the open ones 821 of 834 requests succeeded, with medians of 1.3 to 3.0 s against 0.2 s directly. Not for trading.
- The Node guard stopped 14 of 17 ways around the mixnet and is not an operating-system firewall. The web page does not block a deliberately written direct WebSocket.
- The Nym API, the entry gateway and the web host still see your IP address.
- Relay of pasted or locally signed transfers has been run five times, all self-transfers on BSC testnet; not on mainnet or opBNB.
- `cast` and wallets are untested. Of MCP servers, only the official BNB Chain one was tried. Unaudited.

Written with AI assistance.
