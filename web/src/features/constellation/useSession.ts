/** Connects the page to the map being explored. */
import { useEffect, useRef, useState } from "react";
import { useIndexMissing, useRegistry } from "@/app/queries";
import { useSource } from "@/app/source";
import { type Fleet, fleetsOf } from "@/constellation/look";
import { COMPACT, ROOMY, Session } from "@/constellation/session";
import type { ChainSource } from "@/data/contract";
import { isUnsupported } from "@/ui/primitives";

/** The map outlives the page, so looking at an address and coming back finds it as it was left. */
let kept: Session | null = null;

function claim(mine: Session | null, source: ChainSource, address: string): Session {
  if (kept && kept.source === source) {
    if (kept.centre === address) return kept;
    // The address changed while the map is on screen: move there, keep everything else.
    if (kept === mine && kept.has(address)) {
      kept.recentre(address);
      return kept;
    }
  }
  kept?.dispose();
  const { innerWidth, innerHeight } = window;
  kept = new Session({
    source,
    focus: address,
    axis: innerHeight > innerWidth * 1.1 ? "y" : "x",
    room: Math.min(innerWidth, innerHeight) < 620 ? COMPACT : ROOMY,
  });
  void kept.open(address);
  return kept;
}

export function useSession(address: string): Session | null {
  const source = useSource();
  const mine = useRef<Session | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const fleets = useFleets();

  useEffect(() => {
    mine.current = claim(mine.current, source, address);
    setSession(mine.current);
  }, [source, address]);

  useEffect(() => {
    if (session && fleets.size > 0) session.setFleets(fleets);
  }, [session, fleets]);

  useIndexArrival(session);
  return session;
}

/** A node can finish its index while the page is open. Then a map that had to wait for it fills in. */
function useIndexArrival(session: Session | null) {
  const missing = useIndexMissing();
  const waited = useRef(false);
  useEffect(() => {
    if (missing) waited.current = true;
    else if (waited.current && session) {
      waited.current = false;
      const { centre } = session;
      if (isUnsupported(session.getSnapshot().expansions.get(centre)?.error)) void session.retry(centre);
    }
  }, [missing, session]);
}

const NONE: ReadonlyMap<string, Fleet> = new Map();

/** FluxNodes per payment address, from the live registry. */
export function useFleets(): ReadonlyMap<string, Fleet> {
  const { data } = useRegistry();
  return data ? fleetsOf(data.nodes) : NONE;
}
