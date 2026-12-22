/** Money that moved in the newest block, on its way across the map: a comet for every payment, with its amount. */
import type { Announcement } from "./replay";
import { type Comets, type FlowActor, pointOnFlow } from "./scene";

/** Seconds a comet takes. There are only a few of them, and nobody was waiting for them. */
const FLIGHT = 2.6;
/** Seconds between two of them. */
const APART = 0.35;
/** Brighter than the streams of money that are always there. */
const SMALLEST = 4.6;
/** A block can bring hundreds. These are enough to see that. */
const MOST = 12;

export interface Arrival {
  flow: FlowActor;
  value: bigint;
  /** 0..1, against the largest flow of the centre */
  share: number;
}

export class Arrivals {
  readonly announcements: Announcement[] = [];
  private flying: (Arrival & { elapsed: number })[] = [];

  /** Some are still under way. */
  get any(): boolean {
    return this.flying.length > 0;
  }

  launch(arrivals: readonly Arrival[]): void {
    const largest = [...arrivals].sort((x, y) => y.share - x.share).slice(0, MOST);
    const last = Math.max(0, ...this.flying.map(({ elapsed }) => APART - elapsed));
    for (const [i, arrival] of largest.entries()) this.flying.push({ ...arrival, elapsed: -last - i * APART });
  }

  clear(): void {
    this.flying = [];
    this.announcements.length = 0;
  }

  /** Moves them on and draws them into `comets`. */
  update(dt: number, zoom: number, comets: Comets, onLand: (arrival: Arrival) => void): void {
    comets.begin();
    this.announcements.length = 0;
    this.flying = this.flying.filter((one) => {
      one.elapsed += dt;
      const { flow, value, share, elapsed } = one;
      // Its flow can leave the map before it is there.
      if (flow.index < 0) return false;
      if (elapsed <= 0) return true;
      const t = elapsed / FLIGHT;
      if (t >= 1) {
        onLand(one);
        return false;
      }
      const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      const { from, to } = flow;
      comets.add(flow, eased, SMALLEST + 2.6 * share ** 0.34, Math.hypot(to.x - from.x, to.y - from.y) * zoom);
      this.announcements.push({ at: pointOnFlow(flow, eased), value, progress: eased });
      return true;
    });
  }
}
