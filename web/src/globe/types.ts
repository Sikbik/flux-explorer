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

/**
 * CSS pixels at each side of the canvas that the page covers with something else. Opposite sides may take
 * a little over half of the canvas together; larger insets are scaled down so the planet stays visible.
 */
export interface GlobeInset {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface GlobeOptions {
  quality?: GlobeQuality;
  /** no camera drift, no particle motion, events shown as a brief highlight */
  reducedMotion?: boolean;
  /** drag, zoom, hover and click (false for decorative placements) */
  interactive?: boolean;
  /** pointer is over a node, or null; `x`/`y` in CSS pixels relative to the canvas */
  onHover?: (id: string | null, x: number, y: number) => void;
  onSelect?: (id: string | null) => void;
  /**
   * Keeps the planet centred in the free part of the canvas, so one large canvas can run behind text
   * or panels while light and arcs still pass under them. Default: nothing covered.
   */
  inset?: Partial<GlobeInset>;
  /** CSS pixels over which the picture fades out at the canvas edges, default 0 */
  feather?: number;
  /** runs after each drawn frame; read `project` here to move labels in step with the globe */
  onFrame?: () => void;
  /**
   * The globe gives up, and nothing more will be drawn: its graphics context is gone for good, or drawing takes so
   * long that it holds up the page. The latter only happens while the quality is `auto`.
   */
  onFail?: () => void;
  /** `webgl2` skips WebGPU, for tests and as a way out for a broken driver */
  backend?: "auto" | "webgl2";
  /** measures GPU time for `stats`, for development */
  profile?: boolean;
}

export interface GlobeView {
  lat: number;
  lon: number;
  /** 1 frames the whole planet */
  zoom: number;
}

export interface GlobeStats {
  /** frames in the last second */
  fps: number;
  /** milliseconds of main-thread time per frame, averaged */
  cpu: number;
  /** milliseconds of GPU time per frame, averaged; null unless `profile` is on and supported */
  gpu: number | null;
  quality: Exclude<GlobeQuality, "auto">;
  /** device pixels per CSS pixel in use */
  pixelRatio: number;
  drawCalls: number;
  triangles: number;
  nodes: number;
  sites: number;
}

export interface GlobeHandle {
  setNodes(nodes: GlobeNode[]): void;
  emitBlock(event: GlobeBlockEvent): void;
  /** fly to a node or a place; null returns to the resting view */
  focus(target: { id: string } | GlobeView | null): void;
  /** dim everything but these nodes; null restores */
  setHighlight(ids: string[] | null): void;
  setOptions(options: Pick<GlobeOptions, "quality" | "reducedMotion" | "inset" | "feather">): void;
  /** stop rendering, for a hidden tab or an offscreen canvas */
  setPaused(paused: boolean): void;
  /** screen position of a node in CSS pixels, or null when behind the planet */
  project(id: string): { x: number; y: number } | null;
  /** what drawing costs right now, for a debug readout */
  stats(): GlobeStats;
  dispose(): void;
  readonly backend: "webgpu" | "webgl2";
}

export type CreateGlobe = (canvas: HTMLCanvasElement, options?: GlobeOptions) => Promise<GlobeHandle>;
