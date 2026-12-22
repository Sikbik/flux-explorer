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

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const ease = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);

interface Flight {
  from: View;
  to: View;
  elapsed: number;
  seconds: number;
}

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

  toScreen(p: Point): Point {
    return { x: (p.x - this.x) * this.zoom + this.width / 2, y: (p.y - this.y) * this.zoom + this.height / 2 };
  }

  toMap(p: Point): Point {
    return { x: (p.x - this.width / 2) / this.zoom + this.x, y: (p.y - this.height / 2) / this.zoom + this.y };
  }

  /** The part of the canvas no panel covers. */
  private get clear() {
    const { top, right, bottom, left } = this.insets;
    return {
      width: Math.max(80, this.width - left - right),
      height: Math.max(80, this.height - top - bottom),
      // How far the middle of the clear part is from the middle of the canvas.
      dx: (left - right) / 2,
      dy: (top - bottom) / 2,
    };
  }

  /** The view that shows a box inside the clear part of the canvas. */
  viewOf(box: Box, closest = CLOSEST_FIT): View {
    const { width, height, dx, dy } = this.clear;
    const zoom = clamp(
      Math.min(width / Math.max(1, box.maxX - box.minX), height / Math.max(1, box.maxY - box.minY)),
      MIN_ZOOM,
      closest,
    );
    return this.centred((box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2, zoom, dx, dy);
  }

  private centred(x: number, y: number, zoom: number, dx: number, dy: number): View {
    return { x: x - dx / zoom, y: y - dy / zoom, zoom };
  }

  fly(to: View, seconds = 0.9): void {
    this.anchor = null;
    this.zoomGoal = null;
    this.drift = null;
    const from = { x: this.x, y: this.y, zoom: this.zoom };
    const near =
      Math.hypot(to.x - from.x, to.y - from.y) * from.zoom < 0.5 && Math.abs(to.zoom / from.zoom - 1) < 0.002;
    if (this.still || near || seconds <= 0) {
      Object.assign(this, to);
      this.flight = null;
      return;
    }
    this.flight = { from, to, elapsed: 0, seconds };
  }

  /** Centres a point in the clear part of the canvas. */
  flyTo(p: Point, zoom = this.zoom, seconds = 0.8): void {
    const { dx, dy } = this.clear;
    this.fly(this.centred(p.x, p.y, clamp(zoom, MIN_ZOOM, MAX_ZOOM), dx, dy), seconds);
  }

  /** Moves only as far as needed for a box to be in view. */
  reveal(box: Box, seconds = 0.8): void {
    const { width, height, dx, dy } = this.clear;
    // Judge by where the view is heading, so this never undoes a flight under way.
    const view = this.flight?.to ?? { x: this.x, y: this.y, zoom: this.zoom };
    const middle = { x: view.x + dx / view.zoom, y: view.y + dy / view.zoom };
    const now: Box = {
      minX: middle.x - width / 2 / view.zoom,
      maxX: middle.x + width / 2 / view.zoom,
      minY: middle.y - height / 2 / view.zoom,
      maxY: middle.y + height / 2 / view.zoom,
    };
    if (box.minX >= now.minX && box.maxX <= now.maxX && box.minY >= now.minY && box.maxY <= now.maxY) return;
    const fits = box.maxX - box.minX <= width / view.zoom && box.maxY - box.minY <= height / view.zoom;
    if (fits) {
      const shift = (lo: number, hi: number, a: number, b: number) => (lo < a ? lo - a : hi > b ? hi - b : 0);
      const x = view.x + shift(box.minX, box.maxX, now.minX, now.maxX);
      const y = view.y + shift(box.minY, box.maxY, now.minY, now.maxY);
      this.fly({ x, y, zoom: view.zoom }, seconds);
      return;
    }
    const both: Box = {
      minX: Math.min(now.minX, box.minX),
      minY: Math.min(now.minY, box.minY),
      maxX: Math.max(now.maxX, box.maxX),
      maxY: Math.max(now.maxY, box.maxY),
    };
    this.fly(this.viewOf(both, view.zoom), seconds);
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
    const { dx, dy } = this.clear;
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
      f.elapsed += dt;
      const t = Math.min(1, f.elapsed / f.seconds);
      const k = ease(t);
      // Zoom in even steps; position follows it, so the target grows into place without swinging.
      this.zoom = f.from.zoom * (f.to.zoom / f.from.zoom) ** k;
      const ratio = f.to.zoom / f.from.zoom;
      const s = Math.abs(ratio - 1) < 1e-3 ? k : (1 - ratio ** -k) / (1 - 1 / ratio);
      this.x = f.from.x + (f.to.x - f.from.x) * s;
      this.y = f.from.y + (f.to.y - f.from.y) * s;
      if (t >= 1) {
        Object.assign(this, f.to);
        this.flight = null;
      }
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
