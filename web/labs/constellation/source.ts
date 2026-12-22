/** The made-up network as a data source. Stands in for "@/data" in the harness. */
import { type AddressTx, type ChainSource, type Page, SourceError, type SourceId } from "@/data/contract";
import { makeNetwork } from "./network";

const params = new URLSearchParams(globalThis.location?.search ?? "");
/** Milliseconds every request takes. */
const DELAY = Number(params.get("delay") ?? 260);
/** A fixed clock keeps screenshots comparable. */
export const NOW = params.has("live") ? Math.floor(Date.now() / 1000) : 1_797_900_000;

export const network = makeNetwork(NOW);

const wait = (signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, DELAY);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason);
    });
  });

function pageOf<T>(items: T[], cursor: string | null | undefined, limit: number): Page<T> {
  const start = Number(cursor ?? 0);
  const end = Math.min(items.length, start + limit);
  return { items: items.slice(start, end), next: end < items.length ? String(end) : null, total: items.length };
}

const unsupported = async (): Promise<never> => {
  throw new SourceError("unsupported", "The harness does not have this");
};
/** A live node that runs without its explorer index. */
let bare = params.has("noindex");
/** Finishes the index, as can happen while a page is open. */
export const finishIndex = () => {
  bare = false;
};
const needIndex = () => {
  if (bare) throw new SourceError("unsupported", "This node runs without its explorer index");
};

export function createSource(id: SourceId): ChainSource {
  return {
    id,
    label: "Harness",
    get capabilities() {
      return {
        distribution: false,
        richList: !bare && !params.has("norich"),
        dailyStats: false,
        nodeHistory: false,
        producerStats: false,
        counterparties: false,
        graph: false,
        pairHistory: false,
        balanceHistory: false,
        spentInfo: false,
        headers: false,
        search: false,
      };
    },
    async status(signal) {
      await wait(signal);
      return {
        network: "main",
        height: network.height,
        hash: "",
        time: NOW,
        headers: network.height,
        synced: true,
        supply: { transparent: null, sprout: "0", sapling: "0" },
        nodes: { cumulus: 0, nimbus: 0, stratus: 0 },
        nextPayees: {},
        version: "harness",
        ...(bare ? {} : { index: { height: network.height, ready: true } }),
      };
    },
    async address(address, signal) {
      await wait(signal);
      needIndex();
      const txs = network.history(address);
      if (txs.length === 0) throw new SourceError("notFound", "This address has not been used yet");
      const { balance, received, sent } = network.balance(address);
      const seen = (tx: AddressTx) => ({ height: tx.height ?? network.height, time: tx.time });
      return {
        address,
        balance: String(balance),
        received: String(received),
        sent: String(sent),
        txCount: txs.length,
        utxoCount: null,
        firstSeen: seen(txs.at(-1)!),
        lastSeen: seen(txs[0]!),
        rank: network.rich.find((r) => r.address === address)?.rank ?? null,
      };
    },
    async addressTxs(address, query, signal) {
      await wait(signal);
      needIndex();
      if (params.has("fail")) throw new SourceError("unavailable", "The explorer server did not answer");
      if (params.has("break") && query.cursor) throw new SourceError("unavailable", "The connection was lost");
      return pageOf(network.history(address), query.cursor, query.limit ?? 25);
    },
    async nodes(signal) {
      await wait(signal);
      return { height: network.height, nodes: network.nodes };
    },
    async richList(query, signal) {
      await wait(signal);
      needIndex();
      return pageOf(network.rich, query.cursor, query.limit ?? 100);
    },
    blocks: unsupported,
    block: unsupported,
    tx: unsupported,
    addressTxsWith: unsupported,
    addressCounterparties: unsupported,
    addressGraph: unsupported,
    addressBalance: unsupported,
    addressUtxos: unsupported,
    nodeHistory: unsupported,
    distribution: unsupported,
    dailyStats: unsupported,
    producerStats: unsupported,
    search: unsupported,
    subscribe: () => () => {},
  };
}

export const resolveSourceId = async (): Promise<SourceId> => (bare ? "rattle" : "demo");
