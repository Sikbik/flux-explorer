/** The view onto the map: where it looks and how closely, and how it moves between the two. */
import type { Point } from "./layout";

export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface View {
  x: number;
  y: number;
  /** CSS pixels per map unit */
  zoom: number;
}

export const MIN_ZOOM = 0.16;
export const MAX_ZOOM = 7;
/** Fitting never goes closer than this, so two stars do not fill the screen. */
const CLOSEST_FIT = 1.75;

/** Ways to move a view into the room that is left, right and down, the smallest moves first. */
const ASIDE = [
  [0, 0],
  [0, 0.5],
  [0.5, 0],
  [0, 1],
  [0, -1],
  [1, 0],
  [0.5, 0.5],
  [1, 1],
] as const;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** On its way from one view to another, drawn there as by a spring that does not swing past. */
interface Flight {
  from: View;
  to: View;
  /** the way: pixels right and down, and the change of zoom in the same measure */
  way: readonly [number, number, number];
  /** the part of it that is done, and how much is added per second */
  done: number;
  speed: number;
  pull: number;
}

/** Zooming to e times the size counts as much as moving this many pixels. */
const ZOOM_WAY = 500;
/** With this pull times the seconds a flight should take, all but a few percent of the way are done by then. */
const PULL = 5;
const dot = (a: Flight["way"], b: Flight["way"]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export class Camera {
  x = 0;
  y = 0;
  zoom = 1;
  width = 1;
  height = 1;
  /** parts of the canvas covered by panels */
  insets: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
  /** the user has moved the view, so it no longer follows the map on its own */
  held = false;
  /** cuts instead of flights */
  still = false;

  private flight: Flight | null = null;
  private zoomGoal: number | null = null;
  /** the point that stays under the pointer while zooming */
  private anchor: { screen: Point; map: Point } | null = null;
  private drift: Point | null = null;

  get moving(): boolean {
    return this.flight !== null || this.zoomGoal !== null || this.drift !== null;
  }

  /** The view it is on its way to, or the one it has. */
  get heading(): View {
    return this.flight?.to ?? { x: this.x, y: this.y, zoom: this.zoom };
  }

  toScreen(p: Point): Point {
    return { x: (p.x - this.x) * this.zoom + this.width / 2, y: (p.y - this.y) * this.zoom + this.height / 2 };
  }

  toMap(p: Point): Point {
    return { x: (p.x - this.width / 2) / this.zoom + this.x, y: (p.y - this.height / 2) / this.zoom + this.y };
  }

  /** The part of the canvas no panel covers, less a margin on every side. */
  private clear(margin = 0) {
    const { top, right, bottom, left } = this.insets;
    return {
      width: Math.max(80, this.width - left - right - 2 * margin),
      height: Math.max(80, this.height - top - bottom - 2 * margin),
      // How far the middle of the clear part is from the middle of the canvas.
      dx: (left - right) / 2,
      dy: (top - bottom) / 2,
    };
  }

  /** The view that shows a box inside the clear part of the canvas, with `margin` pixels to spare on every side. */
  viewOf(box: Box, closest = CLOSEST_FIT, margin = 0): View {
    const { width, height, dx, dy } = this.clear(margin);
    const zoom = clamp(
      Math.min(width / Math.max(1, box.maxX - box.minX), height / Math.max(1, box.maxY - box.minY)),
      MIN_ZOOM,
      closest,
    );
    return this.centred((box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2, zoom, dx, dy);
  }

  /** Views that show a box, the largest and most centred one first, for when something lies in the way of that. */
  *viewsOf(box: Box): Generator<View> {
    const { x, y, zoom } = this.viewOf(box);
    const { width, height } = this.clear();
    for (const share of [1, 0.95, 0.9, 0.85]) {
      const closer = zoom * share;
      // Room left on each side of the box.
      const spareX = Math.max(0, width - (box.maxX - box.minX) * closer) / 2;
      const spareY = Math.max(0, height - (box.maxY - box.minY) * closer) / 2;
      const middle = { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 };
      for (const [aside, down] of ASIDE) {
        yield {
          x: middle.x - ((middle.x - x) * zoom + aside * spareX) / closer,
          y: middle.y - ((middle.y - y) * zoom + down * spareY) / closer,
          zoom: closer,
        };
      }
    }
  }

  private centred(x: number, y: number, zoom: number, dx: number, dy: number): View {
    return { x: x - dx / zoom, y: y - dy / zoom, zoom };
  }

  /**
   * Flies to a view in about this many seconds. A flight that gets a new goal on the way keeps its speed, so the
   * view keeps up with a map that grows all the time.
   */
  fly(to: View, seconds = 0.9): void {
    this.anchor = null;
    this.zoomGoal = null;
    this.drift = null;
    const from = { x: this.x, y: this.y, zoom: this.zoom };
    const way = [
      (to.x - from.x) * from.zoom,
      (to.y - from.y) * from.zoom,
      Math.log(to.zoom / from.zoom) * ZOOM_WAY,
    ] as const;
    const length = dot(way, way);
    if (this.still || length < 0.25 || seconds <= 0) {
      Object.assign(this, to);
      this.flight = null;
      return;
    }
    const pull = PULL / seconds;
    const before = this.flight;
    // Only the part of the speed that leads to the new goal, and never so much that it would shoot past.
    const speed = before ? clamp((before.speed * dot(before.way, way)) / length, 0, pull) : 0;
    this.flight = { from, to, way, done: 0, speed, pull };
  }

  /** Centres a point in the clear part of the canvas. */
  flyTo(p: Point, zoom = this.zoom, seconds = 0.8): void {
    const { dx, dy } = this.clear();
    this.fly(this.centred(p.x, p.y, clamp(zoom, MIN_ZOOM, MAX_ZOOM), dx, dy), seconds);
  }

  /**
   * Moves only as far as needed for a box to be in view with `margin` pixels to spare. If it is too large for that
   * the view steps back, and with `keep` far enough to lose nothing that was in view before.
   */
  reveal(box: Box, { seconds = 0.8, margin = 0, keep = false } = {}): void {
    const { width, height, dx, dy } = this.clear(margin);
    // Judge by where the view is heading, so this never undoes a flight under way.
    const view = this.heading;
    const middle = { x: view.x + dx / view.zoom, y: view.y + dy / view.zoom };
    const [wide, high] = [width / 2 / view.zoom, height / 2 / view.zoom];
    const now: Box = {
      minX: middle.x - wide,
      maxX: middle.x + wide,
      minY: middle.y - high,
      maxY: middle.y + high,
    };
    if (box.minX >= now.minX && box.maxX <= now.maxX && box.minY >= now.minY && box.maxY <= now.maxY) return;
    if (box.maxX - box.minX <= 2 * wide && box.maxY - box.minY <= 2 * high) {
      const shift = (lo: number, hi: number, a: number, b: number) => (lo < a ? lo - a : hi > b ? hi - b : 0);
      const x = view.x + shift(box.minX, box.maxX, now.minX, now.maxX);
      const y = view.y + shift(box.minY, box.maxY, now.minY, now.maxY);
      this.fly({ x, y, zoom: view.zoom }, seconds);
      return;
    }
    const whole: Box = keep
      ? {
          minX: Math.min(now.minX, box.minX),
          minY: Math.min(now.minY, box.minY),
          maxX: Math.max(now.maxX, box.maxX),
          maxY: Math.max(now.maxY, box.maxY),
        }
      : box;
    this.fly(this.viewOf(whole, view.zoom, margin), seconds);
  }

  /** Zooms by a factor, keeping a screen point in place. */
  zoomAt(screen: Point, factor: number, instantly = false): void {
    this.held = true;
    this.flight = null;
    this.drift = null;
    const goal = clamp((this.zoomGoal ?? this.zoom) * factor, MIN_ZOOM, MAX_ZOOM);
    this.anchor = { screen, map: this.toMap(screen) };
    if (instantly || this.still) {
      this.zoom = goal;
      this.zoomGoal = null;
      this.pinAnchor();
      this.anchor = null;
    } else this.zoomGoal = goal;
  }

  /** Zooms around the middle of the clear part, for buttons and keys. */
  zoomBy(factor: number): void {
    const { dx, dy } = this.clear();
    this.zoomAt({ x: this.width / 2 + dx, y: this.height / 2 + dy }, factor);
  }

  /** Moves by screen pixels, for dragging. */
  pan(dx: number, dy: number): void {
    this.held = true;
    this.flight = null;
    this.drift = null;
    if (this.zoomGoal !== null) {
      this.zoomGoal = null;
      this.anchor = null;
    }
    this.x -= dx / this.zoom;
    this.y -= dy / this.zoom;
  }

  /** Lets go of a drag at a speed (pixels per second), and glides to a stop. */
  release(vx: number, vy: number): void {
    if (!this.still && Math.hypot(vx, vy) > 80) this.drift = { x: vx, y: vy };
  }

  private pinAnchor(): void {
    if (!this.anchor) return;
    const { screen, map } = this.anchor;
    this.x = map.x - (screen.x - this.width / 2) / this.zoom;
    this.y = map.y - (screen.y - this.height / 2) / this.zoom;
  }

  update(dt: number): void {
    if (this.flight) {
      const f = this.flight;
      // A critically damped spring, solved for the time that passed.
      const left = f.done - 1;
      const push = f.speed + f.pull * left;
      const fade = Math.exp(-f.pull * dt);
      f.done = 1 + (left + push * dt) * fade;
      f.speed = (f.speed - f.pull * push * dt) * fade;
      if ((1 - f.done) * Math.sqrt(dot(f.way, f.way)) < 0.2) {
        Object.assign(this, f.to);
        this.flight = null;
        return;
      }
      // Zoom in even steps; position follows it, so the target grows into place without swinging.
      const k = f.done;
      const ratio = f.to.zoom / f.from.zoom;
      const s = Math.abs(ratio - 1) < 1e-3 ? k : (1 - ratio ** -k) / (1 - 1 / ratio);
      this.zoom = f.from.zoom * ratio ** k;
      this.x = f.from.x + (f.to.x - f.from.x) * s;
      this.y = f.from.y + (f.to.y - f.from.y) * s;
    } else if (this.zoomGoal !== null) {
      this.zoom *= (this.zoomGoal / this.zoom) ** (1 - Math.exp(-dt * 16));
      if (Math.abs(this.zoomGoal / this.zoom - 1) < 0.001) {
        this.zoom = this.zoomGoal;
        this.zoomGoal = null;
      }
      this.pinAnchor();
      if (this.zoomGoal === null) this.anchor = null;
    } else if (this.drift) {
      this.x -= (this.drift.x * dt) / this.zoom;
      this.y -= (this.drift.y * dt) / this.zoom;
      const slow = Math.exp(-dt * 5.2);
      this.drift.x *= slow;
      this.drift.y *= slow;
      if (Math.hypot(this.drift.x, this.drift.y) < 6) this.drift = null;
    }
  }
}
