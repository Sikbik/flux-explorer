/** Names on the map, drawn on a second canvas so text stays crisp. Labels never overlap: the important ones go first. */
import { formatFlux } from "@/chain/units";
import { addressLabel } from "@/lib/labels";
import type { Camera } from "./camera";
import { bodyScale } from "./gl/renderer";
import { fleetSize, footprint, LETTERS, starName } from "./look";
import { css, type Palette, type Rgb } from "./palette";
import type { Announcement } from "./replay";
import type { Scene, StarActor, Target } from "./scene";

interface Shown {
  alpha: number;
  wanted: boolean;
  side: Side;
  /** its Greek letter, when it has one */
  letter: string;
  name: string;
  detail: string;
}

/** Where a label sits relative to its star, in order of preference. */
const SIDES = ["below", "right", "left", "above"] as const;
type Side = (typeof SIDES)[number];

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const hits = (a: Rect, b: Rect) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

/** Between a letter and the name after it. */
const LETTER_GAP = 5;
const NAME_LINE = 13;
const DETAIL_LINE = 13;
/** Seconds between looking for free places again; the labels themselves move every frame. */
const REFRESH = 0.14;

export interface LabelOptions {
  scene: Scene;
  camera: Camera;
  dt: number;
  /** most labels at a time */
  limit: number;
  /** areas to keep out of */
  taken: readonly Rect[];
  announcements: readonly Announcement[];
  /** draw everything at full strength, for a still image */
  instantly?: boolean;
}

export class Labels {
  private readonly palette: Palette;
  private readonly shown = new Map<string, Shown>();
  private readonly widths = new Map<string, number>();
  private wait = 0;
  /** some label is still fading */
  restless = false;

  constructor(palette: Palette) {
    this.palette = palette;
  }

  /** Look for free places again on the next frame. */
  refresh(): void {
    this.wait = 0;
  }

  /** Forget measured text, for when the fonts have arrived. */
  remeasure(): void {
    this.widths.clear();
    this.wait = 0;
  }

  draw(ctx: CanvasRenderingContext2D, options: LabelOptions): void {
    const { scene, camera, dt } = options;
    this.wait -= dt;
    if (this.wait <= 0 || options.instantly) {
      this.arrange(ctx, options);
      this.wait = REFRESH;
    }
    this.restless = false;
    ctx.lineJoin = "round";
    for (const [id, label] of this.shown) {
      const actor = scene.stars.get(id);
      const goal = label.wanted ? 1 : 0;
      label.alpha =
        options.instantly || scene.still ? goal : label.alpha + (goal - label.alpha) * (1 - Math.exp(-dt * 11));
      if (Math.abs(goal - label.alpha) > 0.02) this.restless = true;
      if (!actor || (goal === 0 && label.alpha < 0.02)) {
        this.shown.delete(id);
        continue;
      }
      const alpha = label.alpha * Math.max(0, actor.presence * 1.2 - 0.2) * (1 - actor.dim * 0.7);
      if (alpha > 0.02) this.write(ctx, actor, label, camera, alpha);
    }
    this.announce(ctx, options);
  }

  private get letterFont(): string {
    return `italic 600 13px ${this.palette.fonts.body}`;
  }

  private font(actor: StarActor, detail = false): string {
    const { fonts } = this.palette;
    if (detail) return `400 10.5px ${fonts.body}`;
    if (actor.kind !== "address" || addressLabel(actor.id)) return `650 11.5px ${fonts.display}`;
    return `500 ${actor.star.home === null ? 12 : 11}px ${fonts.mono}`;
  }

  private width(ctx: CanvasRenderingContext2D, font: string, text: string): number {
    const key = `${font}|${text}`;
    let width = this.widths.get(key);
    if (width === undefined) {
      ctx.font = font;
      width = ctx.measureText(text).width;
      if (this.widths.size > 3000) this.widths.clear();
      this.widths.set(key, width);
    }
    return width;
  }

  /** Picks which stars get a label, and on which side it fits. */
  private arrange(ctx: CanvasRenderingContext2D, { scene, camera, limit, taken: covered }: LabelOptions): void {
    const { snapshot } = scene;
    if (!snapshot) return;
    const active: Target | null = scene.hover ?? snapshot.selection;
    const scale = bodyScale(camera.zoom);
    const on = (id: string) =>
      active !== null && (active.type === "star" ? active.id === id : active.a === id || active.b === id);

    const candidates: { actor: StarActor; rank: number; detail: boolean; x: number; y: number; r: number }[] = [];
    const discs: Rect[] = [];
    for (const actor of scene.stars.values()) {
      if (actor.index < 0 || actor.goal.presence === 0 || actor.quiet) continue;
      const p = camera.toScreen(actor.to);
      const r = footprint(actor.goal.radius, actor.fleet) * scale;
      if (p.x < -60 || p.y < -40 || p.x > camera.width + 60 || p.y > camera.height + 40) continue;
      const solid = r * 0.8;
      discs.push({ x0: p.x - solid, y0: p.y - solid, x1: p.x + solid, y1: p.y + solid });
      const lit = on(actor.id);
      const known = addressLabel(actor.id) !== null || actor.kind === "protocol" || actor.kind === "shielded";
      const rank =
        (lit ? 1000 : 0) +
        (actor.star.home === null ? 900 : 0) +
        (known ? 500 : 0) +
        (actor.star.hub ? 400 : 0) +
        (fleetSize(actor.fleet) > 0 ? 40 : 0) +
        (actor.kind === "fold" ? 60 : 0) +
        actor.goal.radius * 4 -
        actor.dim * 300;
      const important = rank >= 400;
      if (!important && actor.goal.radius * scale < 4.6 && camera.zoom < 1.5) continue;
      candidates.push({ actor, rank, detail: important || camera.zoom > 1.45, x: p.x, y: p.y, r });
    }
    candidates.sort((a, b) => b.rank - a.rank);

    for (const label of this.shown.values()) label.wanted = false;
    const taken: Rect[] = [...covered];
    let count = 0;
    for (const c of candidates) {
      if (count >= limit) break;
      const weight = snapshot.weights.stars[c.actor.index]!;
      const name = starName(c.actor.id, weight.members || c.actor.star.members.length);
      const fleet = fleetSize(c.actor.fleet);
      const moved = weight.received + weight.sent;
      const nodes = fleet > 0 ? `${fleet} FluxNode${fleet === 1 ? "" : "s"}` : "";
      const amount = moved > 0n && !scene.replaying ? `${formatFlux(moved, { compact: true, decimals: 1 })} FLUX` : "";
      const detail = c.detail ? [amount, nodes].filter(Boolean).join(", ") : "";
      const letter = snapshot.letters.get(c.actor.id) ?? "";
      const width = Math.max(
        this.width(ctx, this.font(c.actor), name) +
          (letter ? this.width(ctx, this.letterFont, letter) + LETTER_GAP : 0),
        detail ? this.width(ctx, this.font(c.actor, true), detail) : 0,
      );
      const height = NAME_LINE + (detail ? DETAIL_LINE : 0);
      const known = this.shown.get(c.actor.id);
      // Stay on the side it is on, so labels do not hop around. The centre has its name below, whatever it was before.
      const sides =
        known && c.actor.star.home !== null ? [known.side, ...SIDES.filter((side) => side !== known.side)] : SIDES;
      const own = discs.find(
        (d) => Math.abs((d.x0 + d.x1) / 2 - c.x) < 0.01 && Math.abs((d.y0 + d.y1) / 2 - c.y) < 0.01,
      );
      const free = (side: Side, strict: boolean) => {
        const box = boxOf(side, c.x, c.y, c.r, width, height);
        if (box.x0 < 6 || box.x1 > camera.width - 6 || taken.some((t) => hits(box, t))) return false;
        return !strict || !discs.some((d) => d !== own && hits(box, d));
      };
      // The names that matter most may lie over a small star when there is no clear place.
      const place =
        sides.find((side) => free(side, true)) ??
        (c.rank >= 400 || (letter !== "" && LETTERS.indexOf(letter) < 6)
          ? sides.find((side) => free(side, false))
          : undefined);
      if (!place) continue;
      const box = boxOf(place, c.x, c.y, c.r, width, height);
      taken.push({ x0: box.x0 - 5, y0: box.y0 - 2, x1: box.x1 + 5, y1: box.y1 + 2 });
      count++;
      if (known) Object.assign(known, { wanted: true, side: place, letter, name, detail });
      else this.shown.set(c.actor.id, { alpha: 0, wanted: true, side: place, letter, name, detail });
    }
  }

  private write(ctx: CanvasRenderingContext2D, actor: StarActor, label: Shown, camera: Camera, alpha: number): void {
    const { palette } = this;
    const p = camera.toScreen(actor);
    const r = footprint(actor.radius, actor.fleet) * bodyScale(camera.zoom);
    const font = this.font(actor);
    const lead = label.letter ? this.width(ctx, this.letterFont, label.letter) + LETTER_GAP : 0;
    const nameWidth = lead + this.width(ctx, font, label.name);
    const detailWidth = label.detail ? this.width(ctx, this.font(actor, true), label.detail) : 0;
    const width = Math.max(nameWidth, detailWidth);
    const box = boxOf(label.side, p.x, p.y, r, width, NAME_LINE + (label.detail ? DETAIL_LINE : 0));
    const start = (length: number) =>
      label.side === "right" ? box.x0 : label.side === "left" ? box.x1 - length : (box.x0 + box.x1 - length) / 2;
    const bright = actor.star.home === null || actor.emphasis > 0.5;
    const named = actor.kind !== "address" || addressLabel(actor.id) !== null || actor.star.hub;

    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.globalAlpha = alpha;
    // The dark edge keeps text readable over flows. Dimmed labels do without: it would show as a smudge.
    ctx.strokeStyle = css(palette.void, 0.82 * (1 - actor.dim) ** 2);
    ctx.lineWidth = 3.5;
    const text = (value: string, font: string, x: number, y: number, color: Rgb) => {
      ctx.font = font;
      if (actor.dim < 0.7) ctx.strokeText(value, x, y);
      ctx.fillStyle = css(color);
      ctx.fillText(value, x, y);
    };
    const y = box.y0 + 10;
    const x = start(nameWidth);
    if (label.letter) text(label.letter, this.letterFont, x, y, bright ? palette.text1 : palette.blue300);
    text(label.name, font, x + lead, y, bright ? palette.text1 : named ? palette.text2 : palette.text3);
    if (label.detail) {
      text(
        label.detail,
        this.font(actor, true),
        start(detailWidth),
        y + DETAIL_LINE,
        bright ? palette.text2 : palette.text3,
      );
    }
    ctx.globalAlpha = 1;
  }

  /** Large payments during the replay carry their amount with them. */
  private announce(ctx: CanvasRenderingContext2D, { announcements, camera }: LabelOptions): void {
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.font = `600 12.5px ${this.palette.fonts.display}`;
    ctx.lineWidth = 4;
    ctx.strokeStyle = css(this.palette.void, 0.85);
    ctx.fillStyle = css(this.palette.text1);
    const taken: Rect[] = [];
    for (const { at, transfer, progress } of announcements) {
      const p = camera.toScreen(at);
      const text = `${formatFlux(transfer.value, { compact: true, decimals: 0 })} FLUX`;
      const half = this.width(ctx, ctx.font, text) / 2 + 3;
      const box = { x0: p.x - half, x1: p.x + half, y0: p.y - 26, y1: p.y - 10 };
      if (taken.some((t) => hits(box, t))) continue;
      taken.push(box);
      // It appears once the comet has left its star, and is gone before it reaches the next.
      ctx.globalAlpha = Math.max(0, Math.min(1, progress * 6 - 0.9)) * Math.min(1, (1 - progress) * 5);
      ctx.strokeText(text, p.x, p.y - 13);
      ctx.fillText(text, p.x, p.y - 13);
    }
    ctx.globalAlpha = 1;
  }
}

function boxOf(side: Side, x: number, y: number, r: number, width: number, height: number): Rect {
  const gap = 5;
  if (side === "below") return { x0: x - width / 2, x1: x + width / 2, y0: y + r + gap, y1: y + r + gap + height };
  if (side === "above") return { x0: x - width / 2, x1: x + width / 2, y0: y - r - gap - height, y1: y - r - gap };
  if (side === "right")
    return { x0: x + r + gap + 1, x1: x + r + gap + 1 + width, y0: y - height / 2, y1: y + height / 2 };
  return { x0: x - r - gap - 1 - width, x1: x - r - gap - 1, y0: y - height / 2, y1: y + height / 2 };
}
