# Explorer API

The data the website needs from fluxd-rattle. This is a proposal from the website side. The daemon owns
the server side: if something here is too costly or does not fit the index, we change this page.

## Ground rules

- Read-only `GET` on its own port, separate from the private JSON-RPC. No authentication. The explorer
  server proxies `/api/v1/*` to it, so the daemon needs no TLS and no CORS.
- JSON with `camelCase` names. Hashes and transaction IDs are lowercase hex in display order.
- **Amounts are decimal strings of zatoshis** (`"810000000"` is 8.1 FLUX). JSON numbers lose precision
  above 2^53 zatoshis, about 90 million FLUX.
- Lists page by cursor: `?limit=&cursor=`, and the answer carries `next` (`null` at the end).
- Errors: an HTTP status and `{"error": {"code": "not_found", "message": "..."}}`.
- Caching: `Cache-Control: immutable` for anything more than 100 blocks below the tip, and an `ETag`
  made from the tip hash for the rest.

Common shapes:

```ts
type Zat = string;                 // decimal zatoshis
type Tier = "cumulus" | "nimbus" | "stratus";
type TxKind = "coinbase" | "transfer" | "confirm" | "start" | "shielded" | "app";

interface NodeRef {
  collateral: string;              // "txid:vout"
  tier: Tier | null;
  ip: string | null;               // "a.b.c.d[:port]" as the chain states it
  address: string | null;          // payment address
}
interface Payout { role: "cumulus" | "nimbus" | "stratus" | "dev" | "miner"; address: string; value: Zat; node?: NodeRef }
```

## Endpoints

### P0: needed for the first usable explorer

**`GET /api/v1/status`**

```ts
{
  network: "main" | "test";
  height: number; hash: string; time: number;
  headers: number;                 // best header height seen
  synced: boolean;
  supply: { transparent: Zat; sprout: Zat; sapling: Zat };
  nodes: { cumulus: number; nimbus: number; stratus: number };
  nextPayees: { cumulus?: NodeRef; nimbus?: NodeRef; stratus?: NodeRef };
  version: string;
}
```

**`GET /api/v1/blocks?before=<height>&limit=<1..100>`**, newest first.

```ts
{ items: BlockSummary[]; next: string | null }

interface BlockSummary {
  height: number; hash: string; time: number; size: number;
  type: "pow" | "pon";
  txCount: number;
  kinds: Record<TxKind, number>;   // one primary kind per transaction
  transferred: Zat;                // transparent outputs, coinbase excluded
  fees: Zat;
  reward: Zat;                     // coinbase total
  producer: NodeRef | null;        // proof-of-node blocks
  payouts: Payout[];               // coinbase outputs with their role, node attributed if known
}
```

**`GET /api/v1/blocks/{height|hash}`**

```ts
BlockSummary & {
  version: number; previousHash: string; nextHash: string | null;
  merkleRoot: string; saplingRoot: string; bits: string; confirmations: number;
  signature: string | null;        // proof-of-node block signature, hex
  producerPubKey: string | null;   // key that signature verifies against
  header: string | null;           // raw serialized header, hex (lets the browser check the block itself)
  txs: { txid: string; kind: TxKind; value: Zat; inputs: number; outputs: number; node?: NodeRef }[];
}
```

**`GET /api/v1/tx/{txid}`** (including FluxNode start and confirm transactions)

```ts
{
  txid: string; version: number; kind: TxKind;
  block: { height: number; hash: string; time: number }; confirmations: number; size: number;
  inputs: { coinbase?: string; txid?: string; vout?: number; address: string | null; value: Zat | null }[];
  outputs: {
    n: number; value: Zat; address: string | null;
    type: "p2pkh" | "p2sh" | "p2pk" | "opreturn" | "nonstandard";
    data?: string;                 // OP_RETURN payload, hex
    spentBy?: { txid: string; height: number } | null;   // omit if not indexed
  }[];
  shielded: null | {
    saplingBalance: Zat; saplingSpends: number; saplingOutputs: number;
    joinSplits: number; sproutIn: Zat; sproutOut: Zat;
  };
  fluxnode: null | {
    type: "start" | "confirm"; collateral: string; ip: string | null; tier: Tier | null;
    updateType: "initial" | "update" | null; signTime: number | null; benchmarkTime: number | null;
  };
  fee: Zat | null;
}
```

**`GET /api/v1/address/{address}`**

```ts
{
  address: string; balance: Zat; received: Zat; sent: Zat;
  txCount: number; utxoCount: number | null;
  firstSeen: { height: number; time: number } | null;
  lastSeen:  { height: number; time: number } | null;
  rank: number | null;             // position in the rich list
}
```

**`GET /api/v1/address/{address}/txs?cursor=&limit=<1..100>`**, newest first.
Items: `{ txid, height, time, kind, delta: Zat /* signed */, counterparties: string[] /* up to 4 */ }`.

**`GET /api/v1/address/{address}/utxos?cursor=&limit=`**.
Items: `{ txid, vout, value: Zat, height, coinbase: boolean }`.

**`GET /api/v1/nodes`**: the whole deterministic registry (about 7,000 entries; `ETag` changes per block).

```ts
{ height: number; nodes: {
  collateral: string; tier: Tier; ip: string; address: string; pubkey: string; amount: Zat;
  added: number; confirmed: number; lastConfirmed: number; lastPaid: number;
  rank: number;                    // position in its tier's payment queue, 0 = next
}[] }
```

**`GET /api/v1/events`** (Server-Sent Events). The explorer server holds one upstream connection and
fans out to browsers, so the daemon only needs a handful of clients.

```
event: block
data: { "block": BlockSummary, "confirms": NodeRef[], "starts": NodeRef[] }

event: reorg
data: { "from": 3233980, "to": 3233978 }
```

Plus a comment line every 15 s as a heartbeat.

### P1: analytics

**`GET /api/v1/richlist?cursor=&limit=`**: `{ rank, address, balance, txCount }`.

**`GET /api/v1/distribution`**

```ts
{ addresses: number;               // with a non-zero balance
  buckets: { min: Zat; max: Zat | null; count: number; total: Zat }[];   // powers of ten
  top: { n: 10 | 100 | 1000; total: Zat }[] }
```

**`GET /api/v1/stats/daily?from=YYYY-MM-DD&to=YYYY-MM-DD`**: one row per UTC day. About 3,000 days,
well under 1 MB in total, so it can be kept in memory and rebuilt with the index.

```ts
{ date: string; blocks: number; missedSlots: number;      // empty 30 s slots, proof-of-node only
  txs: Record<TxKind, number>; transferred: Zat; fees: Zat; minted: Zat; size: number;
  supply: { transparent: Zat; sprout: Zat; sapling: Zat };
  activeAddresses: number; newAddresses: number;
  nodes: { cumulus: number; nimbus: number; stratus: number } }
```

**`GET /api/v1/nodes/{collateral}`**: the registry entry plus `producedBlocks: number[]` and
`payouts: { height, time, value }[]` (newest first, paged). Needs producer and payee per block.

**`GET /api/v1/stats/producers?blocks=<1..100000>`**: `{ collateral, tier, address, ip, blocks }[]` over
the last N proof-of-node blocks.

**`GET /api/v1/search?q=`**: `{ type: "block" | "tx" | "address" | "node", id: string }[]`. The website can
resolve most inputs itself, so this is last.

## Notes for the index

- About 95% of transactions are FluxNode confirmations. They move no coins and can stay out of address
  data, but people do paste their transaction IDs, so lookup by ID should find them.
- Daily rows and per-block producer and payee attribution are small and unlock the analytics the explorer
  is built around: production fairness, missed slots, payout history and tier counts over time.
- Node locations are not needed from the daemon. The browser gets them from the public Flux stats service
  (about 85 KB compressed).
