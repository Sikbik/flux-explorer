# Recorded answers

Public Flux mainnet data, recorded on 2026-12-22 from the APIs that the sources use. The tests run against
these files, so they need no network.

| File | Content | Recorded from |
| --- | --- | --- |
| `blocks.json` | raw blocks by height, one or two from every era of the chain | `api.runonflux.io/daemon/getblock/<height>/0` |
| `nodes.json` | the FluxNode list at two heights and the raw blocks in between | `/daemon/viewdeterministicfluxnodelist` |
| `transactions.json` | one transaction of each kind | `explorer.runonflux.io/api/tx/<txid>` |
| `answers.json` | short answers of the other endpoints, two addresses among them, one with a transaction that waits for a block; and packets from the explorer's websocket | both |

| `rattle.json` | some answers of the explorer API with the path of each: transactions without a fee, nodes that left or have no IP, histories with and without rewards, what went between two addresses, counterparties, a graph | a fluxd-rattle node with its index |

They are shortened, never altered: `nodes.json` keeps the nodes that take part in the blocks and those at
both ends of the payment queues, transactions come without signatures and proofs, and long lists keep
their first entries. The session ID in the first websocket packet is replaced.

What is in `blocks.json`:

- 1: the first mined block, with its large Equihash solution
- 100,000 and 400,000: Sprout and Sapling transactions
- 558,000: a plain transfer
- 1,054,058: coins leaving the Sapling pool, and a FluxNode start
- 2,020,000: the first proof-of-node block
- 2,811,948: coins leaving the Sprout pool
- 2,996,879: a FluxNode start in the newer format
- 3,234,010: an app payment
