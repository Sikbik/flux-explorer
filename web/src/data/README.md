# Data layer

Everything the explorer shows comes through one interface, `ChainSource` in [contract.ts](contract.ts). Three
sources implement it, and the rest of the app does not know which one it is talking to.

| Source   | Where the data comes from                               | What it cannot do                                                                    |
| -------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `rattle` | A fluxd-rattle node, at `/api/v1` next to the site      | Without the node's optional index: transactions, addresses, statistics, node history |
| `public` | Today's public Flux APIs, straight from the browser     | Blocks and payouts per node; unspent outputs of the dev fund                         |
| `demo`   | A simulated network that runs in the page, also offline | Nothing. None of it is real, and the interface says so                               |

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
the choice saved with `saveSourceId`, then `rattle` if its API answers, and otherwise `public`.

- **Errors** are `SourceError`s. `notFound`: there is no such thing. `unsupported`: this source cannot answer.
  `unavailable`: try again. `invalid`: the question or the answer makes no sense.
- **Capabilities** say what a source can answer right now. Read them when you need them: fluxd-rattle gains some
  once its index is complete.
- **Cancelling**: every method takes an `AbortSignal`. Requests that several callers share end when all of them
  have given up.
- **Live events**: the first event is the newest block, then every block comes once and in order. After a short
  interruption the missing blocks are filled in, after a long one only the last twelve. A reorganisation is a
  `reorg` event followed by the blocks of the new branch. While the push channel is down, the feed polls.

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
