/**
 * Which data the explorer reads (fluxd-rattle, public Flux APIs, or the simulator) is decided once
 * at startup and held here.
 */
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import { createSource, resolveSourceId } from "@/data";
import type { ChainSource, SourceId } from "@/data/contract";
import { Button, UnsupportedAction } from "@/ui/primitives";
import { BootScreen } from "./Boot";

const SourceContext = createContext<ChainSource | null>(null);

export function SourceProvider({ children }: { children: ReactNode }) {
  const [source, setSource] = useState<ChainSource | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    let alive = true;
    resolveSourceId()
      .then((id) => {
        if (alive) setSource(createSource(id));
      })
      .catch((e) => alive && setError(e));
    return () => {
      alive = false;
    };
  }, []);

  if (!source) return <BootScreen error={error} />;
  return (
    <SourceContext.Provider value={source}>
      <UnsupportedAction.Provider value={<SourceFallback />}>{children}</UnsupportedAction.Provider>
    </SourceContext.Provider>
  );
}

/** A way on when the current source cannot answer: the public APIs first, then the simulator. */
export function SourceFallback() {
  const { id } = useSource();
  if (id === "demo") return null;
  return (
    <Button small onClick={() => switchSource(id === "rattle" ? "public" : "demo")}>
      {id === "rattle" ? "Use the public Flux APIs" : "See it with simulated data"}
    </Button>
  );
}

/** The data source choices offered in the interface. */
export const SOURCES: readonly { id: SourceId; name: string; text: string }[] = [
  { id: "rattle", name: "fluxd-rattle", text: "An archive node that checks every block from genesis." },
  { id: "public", name: "Public Flux APIs", text: "Live mainnet from explorer.runonflux.io and api.runonflux.io." },
  { id: "demo", name: "Simulation", text: "A made-up network for trying things out. Nothing is real." },
];

/** Reloads the page with another data source, so no state carries over between sources. */
export function switchSource(id: SourceId) {
  const url = new URL(window.location.href);
  url.searchParams.set("source", id);
  window.location.assign(url);
}

export function useSource(): ChainSource {
  const source = useContext(SourceContext);
  if (!source) throw new Error("useSource must be used inside SourceProvider");
  return source;
}
