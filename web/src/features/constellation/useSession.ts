/** Connects the page to the map being explored. */
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useIndexMissing, useRegistry } from "@/app/queries";
import { useSource } from "@/app/source";
import { type Fleet, fleetsOf } from "@/constellation/look";
import { COMPACT, type Form, ROOMY, Session, type Snapshot, type Trace } from "@/constellation/session";
import { kindOf } from "@/constellation/structure";
import type { ChainSource } from "@/data/contract";
import { isUnsupported } from "@/ui/primitives";
import { parseMapSearch } from "./search";

/** The map outlives the page, so looking at an address and coming back finds it as it was left. */
let kept: Session | null = null;

function claim(mine: Session | null, source: ChainSource, address: string, asked: Partial<Trace>): Session {
  const known = kept !== null && kept.source === source;
  // The address changed while the map is on screen: move there, keep everything else.
  if (known && kept!.centre !== address && kept === mine && kept!.has(address)) kept!.recentre(address);
  if (known && kept!.centre === address) {
    if (Object.keys(asked).length > 0) kept!.setTrace(asked);
    return kept!;
  }
  kept?.dispose();
  kept = new Session({
    source,
    focus: address,
    trace: { ...usualTrace(source), ...asked },
    room: Math.min(window.innerWidth, window.innerHeight) < 620 ? COMPACT : ROOMY,
    ...formOfWindow(),
  });
  void kept.open(address);
  return kept;
}

/** The map takes the form of the window, less what the instruments and the details of a star cover. */
function formOfWindow(): Form {
  const { innerWidth, innerHeight } = window;
  const narrow = innerWidth <= 820 && innerHeight > 520;
  const width = Math.max(200, innerWidth - (narrow ? 30 : 480));
  const height = Math.max(200, innerHeight - (narrow ? 430 : 260));
  const down = height > width;
  return { axis: down ? "y" : "x", shape: Math.max(1.1, Math.min(2.1, down ? height / width : width / height)) };
}

/** Milliseconds a window keeps its size before the map follows. */
const SETTLED = 220;

/** When a window is tiled or a phone turned, the map flows into its new form. */
function useFormOfWindow(session: Session | null) {
  useEffect(() => {
    if (!session) return;
    // It may have been kept from a visit with another window.
    session.reshape(formOfWindow());
    let timer: ReturnType<typeof setTimeout> | undefined;
    const resized = () => {
      clearTimeout(timer);
      timer = setTimeout(() => session.reshape(formOfWindow()), SETTLED);
    };
    window.addEventListener("resize", resized);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("resize", resized);
    };
  }, [session]);
}

/** Two hops show where the money of the neighbours comes from. Without sums that would take minutes. */
export const usualTrace = (source: ChainSource): Trace => ({
  hops: source.capabilities?.counterparties ? 2 : 1,
  way: "both",
});

export function useSession(address: string): Session | null {
  const source = useSource();
  const mine = useRef<Session | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const fleets = useFleets();
  const search: Record<string, unknown> = useSearch({ strict: false });

  const arrive = useEffectEvent(() => {
    mine.current = claim(mine.current, source, address, traceIn(search));
    setSession(mine.current);
    const { star } = parseMapSearch(search);
    if (star) void mine.current.seek(star);
  });
  // What the address bar says counts on arrival. From then on it only follows the map, see useMapInAddress.
  // biome-ignore lint/correctness/useExhaustiveDependencies: another source or address is another map.
  useEffect(arrive, [source, address]);

  useEffect(() => {
    if (session && fleets.size > 0) session.setFleets(fleets);
  }, [session, fleets]);

  useFormOfWindow(session);
  useIndexArrival(session);
  return session;
}

/** How far and which way, as the address bar has it. */
function traceIn(search: Record<string, unknown>): Partial<Trace> {
  const { hops, trace } = parseMapSearch(search);
  return { ...(hops && { hops }), ...(trace && { way: trace }) };
}

/** The star the map is about at the moment, besides its centre. */
function starOf({ focus, selection, quest }: Snapshot): string | undefined {
  if (quest) return quest.address;
  if (selection?.type !== "star" || selection.id === focus) return undefined;
  return kindOf(selection.id) === "address" ? selection.id : undefined;
}

/** Milliseconds until a change is written down. Whoever steps from star to star only leaves the last one. */
const WRITE = 200;

/** Keeps the address bar in step with the map, so a link to it shows the same. */
export function useMapInAddress(session: Session, snapshot: Snapshot) {
  const { hops, way } = snapshot.trace;
  const star = starOf(snapshot);
  const navigate = useNavigate();
  const search: Record<string, unknown> = useSearch({ strict: false });
  /** changes on their way to the address bar, which `search` does not show yet */
  const pending = useRef(0);
  const write = useEffectEvent(() => {
    const usual = usualTrace(session.source);
    const now = { ...usual, ...traceIn(search) };
    const isThere = now.hops === hops && now.way === way && parseMapSearch(search).star === star;
    if (pending.current === 0 && isThere) return;
    const { hops: _, trace: __, star: ___, ...rest } = search;
    const next = {
      ...rest,
      ...(hops !== usual.hops && { hops }),
      ...(way !== usual.way && { trace: way }),
      ...(star && { star }),
    };
    pending.current++;
    void navigate({ to: ".", search: next, replace: true, resetScroll: false, viewTransition: false }).finally(() => {
      pending.current--;
    });
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: written when one of these changes.
  useEffect(() => {
    const timer = setTimeout(write, WRITE);
    return () => clearTimeout(timer);
  }, [hops, way, star]);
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
