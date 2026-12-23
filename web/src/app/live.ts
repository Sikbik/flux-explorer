/**
 * The live feed: one subscription to the source, held in a small store, plus a one-shot event bus
 * for things that animate (globe, heartbeat lattice, block rail).
 */
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent } from "react";
import { create } from "zustand";
import type { BlockSummary, LiveEvent, NodeRef, Page, Registry } from "@/data/contract";
import { useSource } from "./source";

export type Connection = "connecting" | "live" | "polling" | "offline";

export interface BlockEvent {
  block: BlockSummary;
  confirms: NodeRef[];
  starts: NodeRef[];
  /** local time the event arrived, ms */
  receivedAt: number;
}

interface LiveState {
  connection: Connection;
  latest: BlockEvent | null;
  /** the last few events, newest first */
  recent: BlockEvent[];
}

export const useLive = create<LiveState>()(() => ({ connection: "connecting", latest: null, recent: [] }));

const listeners = new Set<(event: BlockEvent) => void>();

/** Calls `handler` for every new block while mounted. */
export function useBlockEvents(handler: (event: BlockEvent) => void): void {
  const onEvent = useEffectEvent(handler);
  useEffect(() => {
    const listener = (event: BlockEvent) => onEvent(event);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);
}

export const RECENT_BLOCKS = 40;

/** Mounted once: keeps the store and the query cache current. */
export function LiveBridge() {
  const source = useSource();
  const queryClient = useQueryClient();

  useEffect(() => {
    useLive.setState({ connection: "connecting", latest: null, recent: [] });
    let lastHeight = 0;
    return source.subscribe((event: LiveEvent) => {
      if (event.type === "connection") {
        useLive.setState({ connection: event.state });
        // What failed while the chain was away is asked for again as soon as it answers.
        if (event.state === "live" || event.state === "polling") {
          void queryClient.invalidateQueries({
            queryKey: [source.id],
            predicate: (query) => query.state.status === "error",
          });
        }
        return;
      }
      if (event.type === "reorg") {
        lastHeight = 0;
        useLive.setState((state) => ({ recent: state.recent.filter(({ block }) => block.height <= event.to) }));
        queryClient.invalidateQueries({ queryKey: [source.id] });
        return;
      }
      if (event.block.height <= lastHeight) return;
      const before = lastHeight;
      lastHeight = event.block.height;

      const entry: BlockEvent = {
        block: event.block,
        confirms: event.confirms,
        starts: event.starts,
        receivedAt: Date.now(),
      };
      useLive.setState((state) => ({ latest: entry, recent: [entry, ...state.recent].slice(0, 20) }));
      const blocks = [source.id, "recent-blocks"];
      const nodes = [source.id, "nodes"];
      const top = queryClient.getQueryData<Page<BlockSummary>>(blocks)?.items[0]?.height;
      const listed = queryClient.getQueryData<Registry>(nodes)?.height;
      queryClient.setQueryData<Page<BlockSummary>>(blocks, (page) =>
        page
          ? {
              ...page,
              items: [event.block, ...page.items.filter((b) => b.height < event.block.height)].slice(0, RECENT_BLOCKS),
            }
          : page,
      );
      // A jump means blocks went by unheard (a sleeping tab, a slow first load): read what they changed again.
      const missed = (known: number | undefined) => known !== undefined && event.block.height > known + 1;
      if (missed(top)) void queryClient.invalidateQueries({ queryKey: blocks });
      // The blocks heard since the node list was read carry it forward.
      if (missed(listed && Math.max(listed, before))) {
        void queryClient.invalidateQueries({ queryKey: nodes }, { cancelRefetch: false });
      }
      queryClient.invalidateQueries({ queryKey: [source.id, "status"] });
      for (const listener of listeners) listener(entry);
    });
  }, [source, queryClient]);

  return null;
}
