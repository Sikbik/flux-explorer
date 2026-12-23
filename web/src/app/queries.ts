/** Cached reads of the data source. Keys start with the source id, so switching sources never mixes data. */
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { Capabilities } from "@/data/contract";
import { RECENT_BLOCKS, useLive } from "./live";
import { useSource } from "./source";

export function useStatus() {
  const source = useSource();
  return useQuery({
    queryKey: [source.id, "status"],
    queryFn: ({ signal }) => source.status(signal),
    // Watched closely while the node builds its explorer index, so progress moves on screen.
    refetchInterval: (query) => (query.state.data?.index?.ready === false ? 4_000 : 30_000),
    placeholderData: keepPreviousData,
  });
}

/** The newest block heard of, by the live feed or the status, whichever is ahead. */
export function useTipBlock(): { height: number; time: number } | null {
  const status = useStatus().data;
  const live = useLive((state) => state.latest?.block);
  if (live && (!status || live.height > status.height)) return { height: live.height, time: live.time };
  return status ? { height: status.height, time: status.time } : null;
}

export function useTip(): number {
  return useTipBlock()?.height ?? 0;
}

/** The newest blocks, kept current by the live feed. */
export function useRecentBlocks() {
  const source = useSource();
  return useQuery({
    queryKey: [source.id, "recent-blocks"],
    queryFn: ({ signal }) => source.blocks({ limit: RECENT_BLOCKS }, signal),
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
  });
}

export function useOlderBlocks(before: number | null) {
  const source = useSource();
  return useInfiniteQuery({
    queryKey: [source.id, "older-blocks", before],
    enabled: before !== null,
    initialPageParam: before ?? 0,
    queryFn: ({ pageParam, signal }) => source.blocks({ before: pageParam, limit: 25 }, signal),
    getNextPageParam: (page) => (page.next === null ? undefined : Number(page.next)),
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/** The blocks in a hole of the list, up to a page at a time. */
export function useBlocksBetween(hole: { below: number; count: number } | null) {
  const source = useSource();
  return useQuery({
    queryKey: [source.id, "blocks-between", hole?.below, hole?.count],
    enabled: hole !== null,
    queryFn: ({ signal }) => source.blocks({ before: hole?.below, limit: Math.min(hole?.count ?? 1, 40) }, signal),
    staleTime: Number.POSITIVE_INFINITY,
  });
}

export function useBlock(id: number | string) {
  const source = useSource();
  return useQuery({
    queryKey: [source.id, "block", id],
    queryFn: ({ signal }) => source.block(id, signal),
    staleTime: 60_000,
    // The newest block gets its successor's hash once that is produced.
    refetchInterval: (query) => (query.state.data?.nextHash === null ? 15_000 : false),
  });
}

export function useTx(txid: string) {
  const source = useSource();
  return useQuery({
    queryKey: [source.id, "tx", txid],
    queryFn: ({ signal }) => source.tx(txid, signal),
    staleTime: 60_000,
    // Watch a pending transaction until a block takes it.
    refetchInterval: (query) => (query.state.data && query.state.data.block === null ? 10_000 : false),
  });
}

/** What the source can do now. A node's index can be finished while the page is open. */
export function useCapabilities(): Capabilities {
  const source = useSource();
  const status = useStatus();
  // Read so the component renders again once the index is ready.
  void status.data?.index?.ready;
  return source.capabilities;
}

/** True when a fluxd-rattle node has no finished explorer index, so history has nothing to show. */
export function useIndexMissing(): boolean {
  const source = useSource();
  const capabilities = useCapabilities();
  // Until the node has answered, there is no telling what it has.
  const answered = useStatus().data !== undefined;
  return source.id === "rattle" && answered && !capabilities.richList;
}

export function useAddress(address: string) {
  const source = useSource();
  return useQuery({
    queryKey: [source.id, "address", address],
    queryFn: ({ signal }) => source.address(address, signal),
    staleTime: 30_000,
  });
}

/** Which part of an address history to show. */
export type HistoryView = "all" | "none" | "only";

export function useAddressTxs(address: string, rewards: HistoryView = "all") {
  const source = useSource();
  const filter = rewards === "all" ? {} : { rewards };
  return useInfiniteQuery({
    queryKey: [source.id, "address-txs", address, rewards],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => source.addressTxs(address, { cursor: pageParam, limit: 25, ...filter }, signal),
    getNextPageParam: (page) => page.next ?? undefined,
    staleTime: 30_000,
  });
}

/** The history behind a balance chart, in large pages so that a long stretch takes few requests. */
export function useBalanceTrail(address: string, enabled: boolean) {
  const source = useSource();
  return useInfiniteQuery({
    queryKey: [source.id, "balance-trail", address],
    enabled,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => source.addressTxs(address, { cursor: pageParam, limit: 100 }, signal),
    getNextPageParam: (page) => page.next ?? undefined,
    staleTime: 60_000,
  });
}

/** What an address held over time, from a source that keeps it. */
export function useBalanceHistory(address: string) {
  const source = useSource();
  const { balanceHistory } = useCapabilities();
  return useQuery({
    queryKey: [source.id, "balance-history", address],
    enabled: balanceHistory,
    queryFn: ({ signal }) => source.addressBalance(address, 500, signal),
    staleTime: 60_000,
    retry: 1,
  });
}

/** With whom an address dealt, the largest sums first, a page at a time. */
export function useCounterparties(address: string) {
  const source = useSource();
  return useInfiniteQuery({
    queryKey: [source.id, "counterparties", address],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => source.addressCounterparties(address, { cursor: pageParam, limit: 50 }, signal),
    getNextPageParam: (page) => page.next ?? undefined,
    staleTime: 60_000,
  });
}

export function useUtxos(address: string, enabled: boolean) {
  const source = useSource();
  return useInfiniteQuery({
    queryKey: [source.id, "utxos", address],
    enabled,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => source.addressUtxos(address, { cursor: pageParam, limit: 50 }, signal),
    getNextPageParam: (page) => page.next ?? undefined,
    staleTime: 30_000,
  });
}

/** The FluxNode registry. Large, so refreshed on a slow cadence rather than every block. */
export function useRegistry() {
  const source = useSource();
  return useQuery({
    queryKey: [source.id, "nodes"],
    queryFn: ({ signal }) => source.nodes(signal),
    staleTime: 60_000,
    refetchInterval: 3 * 60_000,
    placeholderData: keepPreviousData,
  });
}

export function useNodeHistory(collateral: string) {
  const source = useSource();
  return useQuery({
    queryKey: [source.id, "node-history", collateral],
    enabled: source.capabilities.nodeHistory,
    queryFn: ({ signal }) => source.nodeHistory(collateral, signal),
    staleTime: 60_000,
  });
}

export function useRichList() {
  const source = useSource();
  return useInfiniteQuery({
    queryKey: [source.id, "rich-list"],
    enabled: source.capabilities.richList,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => source.richList({ cursor: pageParam, limit: 100 }, signal),
    getNextPageParam: (page) => page.next ?? undefined,
    staleTime: 5 * 60_000,
  });
}

export function useDistribution() {
  const source = useSource();
  return useQuery({
    queryKey: [source.id, "distribution"],
    enabled: source.capabilities.distribution,
    queryFn: ({ signal }) => source.distribution(signal),
    staleTime: 10 * 60_000,
  });
}

export function useDailyStats(from: string, to: string) {
  const source = useSource();
  return useQuery({
    queryKey: [source.id, "daily", from, to],
    enabled: source.capabilities.dailyStats,
    queryFn: ({ signal }) => source.dailyStats({ from, to }, signal),
    staleTime: 10 * 60_000,
    placeholderData: keepPreviousData,
  });
}

export function useProducerStats(blocks: number) {
  const source = useSource();
  return useQuery({
    queryKey: [source.id, "producers", blocks],
    enabled: source.capabilities.producerStats,
    queryFn: ({ signal }) => source.producerStats(blocks, signal),
    staleTime: 5 * 60_000,
    placeholderData: keepPreviousData,
  });
}
