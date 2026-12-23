# Data layer

Everything the explorer shows comes through one interface, `ChainSource` in [contract.ts](contract.ts). Three
sources implement it, and the rest of the app does not know which one it is talking to.

| Source   | Where the data comes from                               | What it cannot do                                                                                          |
| -------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `rattle` | A fluxd-rattle node, at `/api/v1` next to the site      | Without the node's optional index: transactions, addresses, statistics, node history                       |
| `public` | Today's public Flux APIs, straight from the browser     | Blocks and payouts per node, counterparties, empty slots; see [its limits](#the-limits-of-the-public-apis) |
| `demo`   | A simulated network that runs in the page, also offline | Graphs. None of it is real, and the interface says so                                                      |

## Using it

```ts
import { createSource, resolveSourceId } from "@/data";
import { loadLocations } from "@/data/geo";

const source = createSource(await resolveSourceId());
const { items } = await source.blocks({ limit: 40 });
const places = await loadLocations(source); // Map from host IP to place, empty when there is no answer

const stop = source.subscribe((event) => {
  if (event.type === "block") console.log(event.block.height);
});
```

`resolveSourceId` takes `?source=rattle|public|demo` from the address first (it then holds for the tab), then
the choice saved with `saveSourceId`, then `rattle` if its API answers and the node has caught up, and otherwise
`public`. During the node's first sync the public APIs stand in for it, and `nodeBehind` says so.

- **Errors** are `SourceError`s. `notFound`: there is no such thing. `unsupported`: this source cannot answer.
  `unavailable`: try again. `invalid`: the question or the answer makes no sense.
- **Capabilities** say what a source can answer right now. Read them when you need them: fluxd-rattle gains some
  once its index is complete.
- **Cancelling**: every method takes an `AbortSignal`. Requests that several callers share end when all of them
  have given up.
- **Live events**: the first event is the newest block, then every block comes once and in order. After a short
  interruption the missing blocks are filled in, after a long one only the last twelve. A reorganisation is a
  `reorg` event followed by the blocks of the new branch. While the push channel is down, the feed polls.
- **Addresses**: a balance is the one after the newest transaction in a block, which is the one in `lastSeen`.
  Transactions that wait for a block are in the history with `height: null`, and in none of the sums.
- **Histories** come whole, without block rewards, or with nothing but those (`rewards`). A page with such a filter
  can be short or even empty though there is more. Only `next: null` is the end, and a cursor belongs to its filter.
- **Counterparties** are added up over an address's whole history by fluxd-rattle, and from its newest
  transactions by the simulation, 200 of them unless you ask for others. Where several paid together, the sums are
  estimates. fluxd-rattle also answers for up to 200 addresses at once (`counterpartiesOfMany`).
- **What went between two addresses** (`addressTxsWith`) comes with the sums of all pages on every page. The public
  APIs cannot look for it (`capabilities.pairHistory`).
- **Graphs** have the addresses around one of them in a single answer, up to four steps away, and all that ever went
  between any two of these, by month if you ask for that. Only fluxd-rattle makes them (`capabilities.graph`). They
  follow the largest sums, so they do not replace asking an address for its counterparties. How the constellation
  makes do without them is in `src/constellation/walk.ts`.

## The limits of the public APIs

- **Daily statistics go back two years.** The explorer's series end after 730 days, whatever one asks for, and that
  includes `days=all`. No other endpoint has older days. They would have to be added up from their blocks, 1.8
  million of them.
- **Empty slots are not known** (`missedSlots` is null). They are not the 2,880 slots of a day minus its blocks, since
  blocks can share a slot: on 20 December 2026 only one block was missing, but 27 slots were empty.
- **The next nodes to be paid** come from the node list, which is 4 MB. The source loads it for pages that show nodes.
  On the others `nextPayees` is empty.
- **Rewards cannot be filtered** by the explorer. Without them, a history comes from two services
  (`sources/public/payments.ts`) and a page takes a second or two. For nothing but rewards the source looks through up
  to 175 lines per page, so pages are empty for an address that gets none.
- **The dev fund** has more transactions than the explorer can handle well. `sources/public/devfund.ts` says how its
  history and balance come about. Its unspent outputs, and its history without rewards, are not available.

## The simulation

`?source=demo` follows the real rules: queues, rewards, fees, maturity, signatures. Every coin can be traced back
to the first block. The same seed gives the same network on every device.

| Option      | Meaning                                      |
| ----------- | -------------------------------------------- |
| `&speed=10` | New blocks arrive ten times faster (1 to 60) |
| `&seed=7`   | Another network                              |

## Files

- `sources/`: the three sources. Each has its own chunk, downloaded when it is first used.
- `net/`: what the sources share: requests with limits and mirrors, caching, shape checks, the live feed.
- `sources/fixtures/`: recorded answers for the tests, described in their own README. The tests need no network.
