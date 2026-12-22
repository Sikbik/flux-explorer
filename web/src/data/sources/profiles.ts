/** What each source is called and can do, apart from its code, so that code is only loaded when used. */
import type { Capabilities, SourceId } from "@/data/contract";

export const LABELS: Record<SourceId, string> = {
  rattle: "fluxd-rattle",
  public: "Public Flux APIs",
  demo: "Simulation",
};

const EVERYTHING: Capabilities = {
  distribution: true,
  richList: true,
  dailyStats: true,
  nodeHistory: true,
  producerStats: true,
  counterparties: true,
  spentInfo: true,
  headers: true,
  search: true,
};

/** Blocks, nodes and live events */
const WITHOUT_INDEX: Capabilities = {
  distribution: false,
  richList: false,
  dailyStats: false,
  nodeHistory: false,
  producerStats: false,
  counterparties: false,
  spentInfo: false,
  headers: true,
  search: false,
};

/** `indexed`: whether fluxd-rattle has its optional explorer index, and the index is complete. */
export function capabilitiesOf(id: SourceId, indexed: boolean): Capabilities {
  if (id === "rattle") return indexed ? EVERYTHING : WITHOUT_INDEX;
  // The public APIs do not index blocks by node, nor add up who paid whom.
  return id === "public" ? PUBLIC : EVERYTHING;
}

const PUBLIC: Capabilities = { ...EVERYTHING, nodeHistory: false, producerStats: false, counterparties: false };
