/** How much the globe spends per frame, and a governor that spends less when frames run long. */
import type { GlobeQuality } from "./types";

export interface Tier {
  name: "low" | "medium" | "high";
  /** most device pixels per CSS pixel. On a phone this decides, on a large canvas `megapixels` does. */
  dpr: number;
  /** most pixels to shade, in millions; large canvases on dense screens scale down to it */
  megapixels: number;
  samples: 0 | 4;
  bloom: boolean;
  /** skip the finest level of land cells */
  coarse: boolean;
}

export const TIERS: Record<Tier["name"], Tier> = {
  high: { name: "high", dpr: 2, megapixels: 8.5, samples: 4, bloom: true, coarse: false },
  medium: { name: "medium", dpr: 2, megapixels: 4, samples: 4, bloom: true, coarse: false },
  low: { name: "low", dpr: 1.5, megapixels: 1.6, samples: 0, bloom: false, coarse: true },
};

/** The tier to start with. `auto` guesses from the device; the governor corrects the guess. */
export function initialTier(quality: GlobeQuality): Tier["name"] {
  if (quality !== "auto") return quality;
  const cores = navigator.hardwareConcurrency ?? 4;
  const touch = matchMedia("(pointer: coarse)").matches;
  if (cores <= 4) return "low";
  return touch || cores <= 6 ? "medium" : "high";
}

/** Device pixels per CSS pixel for a canvas of this size. */
export function pixelRatio(tier: Tier, width: number, height: number, scale: number): number {
  const wanted = Math.min(globalThis.devicePixelRatio || 1, tier.dpr) * scale;
  const most = Math.sqrt((tier.megapixels * 1e6) / Math.max(1, width * height));
  return Math.max(0.5, Math.min(wanted, most));
}

/**
 * Watches how long frames take while the globe is moving. When the display cannot keep up it lowers
 * the resolution in two steps, then the tier. It never climbs back, so quality does not flicker.
 */
export class Governor {
  private slow = 0;
  private watched = 0;
  private average = 0;

  /** Returns true when it is time to step down. `interval` is the time between frames, milliseconds. */
  frame(interval: number): boolean {
    // Gaps are the page doing something else, or a tab coming back.
    if (interval > 250) return false;
    this.average += (interval - this.average) * 0.08;
    this.watched += interval;
    if (this.watched < 1500) return false;
    this.slow = this.average > 22 ? this.slow + interval : Math.max(0, this.slow - interval * 2);
    if (this.slow < 1200) return false;
    this.reset();
    return true;
  }

  reset(): void {
    this.slow = 0;
    this.watched = 0;
    this.average = 0;
  }
}
