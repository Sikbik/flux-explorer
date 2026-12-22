/**
 * The contract between the interface and the globe engine. The app only imports these types and
 * `createGlobe` from "./index", so the engine stays a lazy-loaded chunk that can be swapped out.
 */
import type { Tier } from "@/data/contract";

export interface GlobeNode {
  /** collateral "txid:vout" */
  id: string;
  lat: number;
  lon: number;
  tier: Tier;
}

export interface GlobeBlockEvent {
  height: number;
  /** node id of the producer, when known and located */
  producer?: string;
  /** the paid nodes, when known */
  payees: { tier: Tier; id: string }[];
  /** nodes whose confirmation is in this block */
  confirms: string[];
  /** nodes starting in this block */
  starts: string[];
}

export type GlobeQuality = "auto" | "low" | "medium" | "high";

export interface GlobeOptions {
  quality?: GlobeQuality;
  /** no camera drift, no particle motion, events shown as a brief highlight */
  reducedMotion?: boolean;
  /** drag, zoom, hover and click (false for decorative placements) */
  interactive?: boolean;
  /** pointer is over a node, or null; `x`/`y` in CSS pixels relative to the canvas */
  onHover?: (id: string | null, x: number, y: number) => void;
  onSelect?: (id: string | null) => void;
}

export interface GlobeView {
  lat: number;
  lon: number;
  /** 1 frames the whole planet */
  zoom: number;
}

export interface GlobeHandle {
  setNodes(nodes: GlobeNode[]): void;
  emitBlock(event: GlobeBlockEvent): void;
  /** fly to a node or a place; null returns to the resting view */
  focus(target: { id: string } | GlobeView | null): void;
  /** dim everything but these nodes; null restores */
  setHighlight(ids: string[] | null): void;
  setOptions(options: Pick<GlobeOptions, "quality" | "reducedMotion">): void;
  /** stop rendering, for a hidden tab or an offscreen canvas */
  setPaused(paused: boolean): void;
  /** screen position of a node in CSS pixels, or null when behind the planet */
  project(id: string): { x: number; y: number } | null;
  dispose(): void;
  readonly backend: "webgpu" | "webgl2";
}

export type CreateGlobe = (canvas: HTMLCanvasElement, options?: GlobeOptions) => Promise<GlobeHandle>;
