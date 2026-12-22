/**
 * Where the explorer gets its data. `resolveSourceId` decides, `createSource` hands out the source:
 *
 *   const source = createSource(await resolveSourceId());
 *   const status = await source.status();
 *   const stop = source.subscribe((event) => { ... });
 *
 * The code of a source is only downloaded when it is first used.
 */
import { type ChainSource, SourceError, type SourceId, type Status } from "@/data/contract";
import type { LocatedSource } from "./geo";
import { capabilitiesOf, LABELS } from "./sources/profiles";

const SAVED = "flux-explorer:source";
const PROBE_TIMEOUT = 2_500;

const isSourceId = (value: unknown): value is SourceId => typeof value === "string" && Object.hasOwn(LABELS, value);

/**
 * Decides which source to use:
 * 1. `?source=rattle|public|demo` in the address, which then holds for the browser tab, so moving around
 *    and reloading keep it. It is not saved: a link to the simulation must not change what the next visit shows;
 * 2. the choice saved with `saveSourceId`;
 * 3. fluxd-rattle, when its API answers next to the site; otherwise the public APIs.
 */
export async function resolveSourceId(): Promise<SourceId> {
  const asked = new URLSearchParams(globalThis.location?.search ?? "").get("source");
  if (isSourceId(asked)) write("sessionStorage", asked);
  const choice = isSourceId(asked) ? asked : (read("sessionStorage") ?? read("localStorage"));
  if (choice && choice !== "rattle") return choice;
  // Asked even when the choice is made: what fluxd-rattle can do depends on its index, and the first view
  // wants to know.
  const answers = await rattleAnswers();
  return choice ?? (answers ? "rattle" : "public");
}

/** Remembers a choice for later visits; null returns to the automatic one. */
export function saveSourceId(id: SourceId | null): void {
  write("sessionStorage", null);
  write("localStorage", id);
}

export function createSource(id: SourceId): ChainSource {
  switch (id) {
    case "rattle":
      return deferred(id, async () => new (await import("./sources/rattle")).RattleSource({ indexed }));
    case "public":
      return deferred(id, async () => new (await import("./sources/public")).PublicSource());
    case "demo": {
      const load = async () => {
        const { DemoSource, readDemoOptions } = await import("./sources/demo");
        return new DemoSource(readDemoOptions(globalThis.location?.search ?? ""));
      };
      return deferred(id, load);
    }
  }
}

/** Whether fluxd-rattle has its explorer index, as far as `rattleAnswers` found out. */
let indexed = false;

/** The daemon's API, or the server in front of it, answers with a status. A site without it may answer with a page. */
async function rattleAnswers(): Promise<boolean> {
  try {
    const response = await fetch("/api/v1/status", {
      signal: AbortSignal.timeout(PROBE_TIMEOUT),
      headers: { accept: "application/json" },
    });
    if (!response.ok) return false;
    const status = (await response.json()) as Partial<Status> | null;
    indexed = status?.index?.ready === true;
    return typeof status?.height === "number" && typeof status.hash === "string";
  } catch {
    return false;
  }
}

/** Storage can be switched off, and then there is nothing to remember. */
function read(storage: "sessionStorage" | "localStorage"): SourceId | null {
  try {
    const value = globalThis[storage].getItem(SAVED);
    return isSourceId(value) ? value : null;
  } catch {
    return null;
  }
}

function write(storage: "sessionStorage" | "localStorage", id: SourceId | null): void {
  try {
    if (id === null) globalThis[storage].removeItem(SAVED);
    else globalThis[storage].setItem(SAVED, id);
  } catch {
    // See above.
  }
}

function deferred(id: SourceId, load: () => Promise<ChainSource>): ChainSource {
  let loaded: ChainSource | null = null;
  let loading: Promise<ChainSource> | null = null;
  const ready = () => {
    loading ??= load().then(
      (source) => {
        loaded = source;
        return source;
      },
      (cause) => {
        // A failed download must not be final.
        loading = null;
        throw new SourceError("unavailable", "A part of the explorer could not be loaded.", { cause });
      },
    );
    return loading;
  };
  const source: ChainSource & Partial<LocatedSource> = {
    id,
    label: LABELS[id],
    // To be read when needed: fluxd-rattle can do more once its index is complete.
    get capabilities() {
      return loaded?.capabilities ?? capabilitiesOf(id, indexed);
    },
    status: async (signal) => (await ready()).status(signal),
    blocks: async (query, signal) => (await ready()).blocks(query, signal),
    block: async (block, signal) => (await ready()).block(block, signal),
    tx: async (txid, signal) => (await ready()).tx(txid, signal),
    address: async (address, signal) => (await ready()).address(address, signal),
    addressTxs: async (address, query, signal) => (await ready()).addressTxs(address, query, signal),
    addressTxsWith: async (address, other, query, signal) =>
      (await ready()).addressTxsWith(address, other, query, signal),
    addressCounterparties: async (address, query, signal) =>
      (await ready()).addressCounterparties(address, query, signal),
    counterpartiesOfMany: async (addresses, query, signal) => {
      const source = await ready();
      if (source.counterpartiesOfMany) return source.counterpartiesOfMany(addresses, query, signal);
      throw new SourceError("unsupported", "This source is asked about one address at a time.");
    },
    addressGraph: async (address, query, signal) => (await ready()).addressGraph(address, query, signal),
    addressBalance: async (address, points, signal) => (await ready()).addressBalance(address, points, signal),
    addressUtxos: async (address, query, signal) => (await ready()).addressUtxos(address, query, signal),
    nodes: async (signal) => (await ready()).nodes(signal),
    nodeHistory: async (collateral, signal) => (await ready()).nodeHistory(collateral, signal),
    richList: async (query, signal) => (await ready()).richList(query, signal),
    distribution: async (signal) => (await ready()).distribution(signal),
    dailyStats: async (range, signal) => (await ready()).dailyStats(range, signal),
    producerStats: async (blocks, signal) => (await ready()).producerStats(blocks, signal),
    search: async (query, signal) => (await ready()).search(query, signal),
    subscribe(listener) {
      let stop: (() => void) | null = null;
      let ended = false;
      ready().then(
        (target) => {
          if (!ended) stop = target.subscribe(listener);
        },
        () => {
          if (!ended) listener({ type: "connection", state: "offline" });
        },
      );
      return () => {
        ended = true;
        stop?.();
      };
    },
  };
  if (id === "demo") source.locations = async (signal) => ((await ready()) as LocatedSource).locations(signal);
  return source;
}
