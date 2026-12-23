/** Names on the map, drawn on a second canvas so text stays crisp. Labels never overlap: the important ones go first. */
import { formatFlux, ZAT_PER_FLUX } from "@/chain/units";
import type { Camera } from "./camera";
import { bodyScale } from "./gl/renderer";
import { onOrbit, type Point } from "./layout";
import { DOTS, FRAME, fleetSize, footprint, LETTERS, starName } from "./look";
import { css, type Palette, type Rgb } from "./palette";
import type { Announcement } from "./replay";
import type { Scene, StarActor } from "./scene";

/** What a label says, and how much room that takes. */
interface Text {
  font: string;
  /** its Greek letter, when it has one, and the room for that */
  letter: string;
  lead: number;
  name: string;
  detail: string;
  /** letter and name together, the detail, and the wider of the two */
  nameWidth: number;
  detailWidth: number;
  width: number;
  height: number;
}

interface Shown {
  alpha: number;
  wanted: boolean;
  side: Side;
  /** the side that points outward lay beyond the edge of the view, so this one is only for the time being */
  pushed: boolean;
  text: Text;
}

/** Where a label sits relative to its star. */
type Side = "below" | "right" | "left" | "above";

/** The places to try, first the one that points away from the centre: that is where the room is. */
const PLACES: Record<Side, readonly Side[]> = {
  left: ["left", "below", "above", "right"],
  right: ["right", "below", "above", "left"],
  above: ["above", "right", "left", "below"],
  below: ["below", "right", "left", "above"],
};

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const hits = (a: Rect, b: Rect) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
/** How far apart two rectangles are along the axis that separates them, 0 or less when they touch. */
const distance = (a: Rect, b: Rect) => Math.max(a.x0 - b.x1, b.x0 - a.x1, a.y0 - b.y1, b.y0 - a.y1);
/** Below this an amount that travels with a comet has decimals. */
const EXACT = 1_000n * ZAT_PER_FLUX;
/** Pixels from other text at which the name of an orbit starts to fade. */
const FADE = 12;

/** Finds out quickly whether something lies in the way, by keeping what is where in a grid. */
class Grid {
  private readonly cells = new Map<number, Rect[]>();

  add(rect: Rect): void {
    this.over(rect, (key) => {
      const cell = this.cells.get(key);
      if (cell) cell.push(rect);
      else this.cells.set(key, [rect]);
      return false;
    });
  }

  /** Whether anything touches the rectangle. */
  touches(rect: Rect): boolean {
    return this.over(rect, (key) => {
      for (const other of this.cells.get(key) ?? NOTHING) if (hits(rect, other)) return true;
      return false;
    });
  }

  /** How much of anything but `except` the rectangle covers, in square pixels. */
  covers(rect: Rect, except: Rect): number {
    let area = 0;
    this.over(rect, (key, x, y) => {
      for (const other of this.cells.get(key) ?? NOTHING) {
        if (other === except) continue;
        // Only what lies in this cell, as the other one may be in several.
        const width = Math.min(rect.x1, other.x1, (x + 1) * CELL) - Math.max(rect.x0, other.x0, x * CELL);
        const height = Math.min(rect.y1, other.y1, (y + 1) * CELL) - Math.max(rect.y0, other.y0, y * CELL);
        if (width > 0 && height > 0) area += width * height;
      }
      return false;
    });
    return area;
  }

  private over({ x0, y0, x1, y1 }: Rect, visit: (key: number, x: number, y: number) => boolean): boolean {
    for (let y = Math.floor(y0 / CELL); y <= Math.floor(y1 / CELL); y++) {
      for (let x = Math.floor(x0 / CELL); x <= Math.floor(x1 / CELL); x++) if (visit(y * 4096 + x, x, y)) return true;
    }
    return false;
  }
}
const CELL = 56;
const NOTHING: readonly Rect[] = [];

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

  private readonly letterFont: string;
  private readonly detailFont: string;

  constructor(palette: Palette) {
    this.palette = palette;
    this.letterFont = `italic 600 13px ${palette.fonts.body}`;
    this.detailFont = `400 10.5px ${palette.fonts.body}`;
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
    this.nameOrbits(ctx, options);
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

  private font(actor: StarActor): string {
    const { fonts } = this.palette;
    const { hop } = actor.star;
    if (actor.kind !== "address" || actor.landmark) return `650 ${hop > 1 ? 10.5 : 11.5}px ${fonts.display}`;
    return `500 ${hop === 0 ? 12 : hop === 1 ? 11 : 10}px ${fonts.mono}`;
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
    const { zoom } = camera;
    const scale = bodyScale(zoom);
    const down = snapshot.layout.axis === "y";

    const candidates: { actor: StarActor; rank: number; x: number; y: number; r: number; disc: Rect }[] = [];
    const discs = new Grid();
    for (const actor of scene.starRows) {
      if (actor.index < 0 || actor.goal.presence === 0 || actor.quiet) continue;
      const x = (actor.to.x - camera.x) * zoom + camera.width / 2;
      const y = (actor.to.y - camera.y) * zoom + camera.height / 2;
      if (x < -60 || y < -40 || x > camera.width + 60 || y > camera.height + 40) continue;
      const { goal } = actor;
      const r = extentOf(actor, goal.radius, scale);
      const solid = r * 0.8;
      const disc = { x0: x - solid, y0: y - solid, x1: x + solid, y1: y + solid };
      discs.add(disc);
      const rank = importance(actor, snapshot.letters.get(actor.id));
      if (rank < IMPORTANT && goal.radius * scale < 4.1 && zoom < 1.5) continue;
      candidates.push({ actor, rank, x, y, r, disc });
    }
    candidates.sort((a, b) => b.rank - a.rank);

    for (const label of this.shown.values()) label.wanted = false;
    const within = (box: Rect) => box.x0 >= 6 && box.x1 <= camera.width - 6;
    const taken = new Grid();
    for (const rect of covered) taken.add(rect);
    for (const { box } of orbitNames(scene, camera)) taken.add(box);
    let count = 0;
    // Where hundreds compete for the last free places, going through all of them would only take time.
    for (const c of candidates.slice(0, limit * 6)) {
      if (count >= limit) break;
      const { actor, rank } = c;
      const { star, id } = actor;
      const weight = snapshot.weights.stars[actor.index]!;
      const name = snapshot.names.get(id) ?? starName(id, weight.members || star.members.length);
      const letter = snapshot.letters.get(id) ?? "";
      const font = this.font(actor);
      const lead = letter ? this.width(ctx, this.letterFont, letter) + LETTER_GAP : 0;
      const nameWidth = lead + this.width(ctx, font, name);
      const textWith = (detail: string): Text => {
        const detailWidth = detail ? this.width(ctx, this.detailFont, detail) : 0;
        const width = Math.max(nameWidth, detailWidth);
        const height = NAME_LINE + (detail ? DETAIL_LINE : 0);
        return { font, letter, lead, name, detail, nameWidth, detailWidth, width, height };
      };
      const known = this.shown.get(id);
      const outward: Side = kindIsAxial(actor) ? "below" : OUTWARD[down ? 1 : 0][star.side < 0 ? 0 : 1];
      // Stay on the side it is on, so labels do not hop around; but not on one it was pushed to by the edge of the
      // view, as happens while the view is still coming to rest. Those of the centre are tried in two rounds.
      const kept = known?.pushed ? undefined : known?.side;
      const rounds: readonly (readonly Side[])[] =
        star.hop === 0 ? CENTRE[down ? 1 : 0] : [kept ? [kept, ...PLACES[outward]] : PLACES[outward]];
      const matters = rank >= IMPORTANT || among(letter) < LARGEST;
      const sideFor = ({ width, height }: Text): Side | null => {
        for (const sides of rounds) {
          let side: Side | null = null;
          let least = Number.POSITIVE_INFINITY;
          for (const at of sides) {
            const box = boxOf(at, c.x, c.y, c.r, width, height);
            if (!within(box) || taken.touches(box)) continue;
            const hidden = discs.covers(box, c.disc);
            // The names that matter most may lie over lesser stars when there is no clear place, but over as little
            // of them as possible. Moving there has to be worth it.
            const cost = at === kept ? hidden * 0.7 : hidden;
            if (cost < least && (hidden === 0 || matters)) {
              side = at;
              least = cost;
            }
            if (hidden === 0) break;
          }
          if (side) return side;
        }
        return null;
      };
      const full = matters || star.hop <= 1 || zoom > 1.6;
      let text = textWith(full ? this.detailOf(actor, weight.received + weight.sent, scene.replaying) : "");
      let side = sideFor(text);
      // Where there is no room for more, the name alone is better than nothing.
      if (!side && matters && text.detail) {
        text = textWith("");
        side = sideFor(text);
      }
      // No name that comes later may cover this star.
      taken.add(c.disc);
      if (!side) continue;
      const box = boxOf(side, c.x, c.y, c.r, text.width, text.height);
      taken.add({ x0: box.x0 - 5, y0: box.y0 - 2, x1: box.x1 + 5, y1: box.y1 + 2 });
      count++;
      const first = PLACES[outward][0]!;
      const pushed = star.hop > 0 && side !== first && !within(boxOf(first, c.x, c.y, c.r, text.width, text.height));
      if (known) Object.assign(known, { wanted: true, side, pushed, text });
      else this.shown.set(id, { alpha: 0, wanted: true, side, pushed, text });
    }
  }

  private detailOf(actor: StarActor, moved: bigint, replaying: boolean): string {
    const nodes = fleetSize(actor.fleet);
    const parts: string[] = [];
    if (moved > 0n && !replaying) parts.push(`${formatFlux(moved, { compact: true, decimals: 1 })} FLUX`);
    if (nodes > 0) parts.push(`${nodes} FluxNode${nodes === 1 ? "" : "s"}`);
    if (actor.star.busy) parts.push("busy");
    return parts.join(", ");
  }

  /** Each orbit says how far out it is, in a gap of its line. The names fade where they would run into other text. */
  private nameOrbits(ctx: CanvasRenderingContext2D, { scene, camera, taken }: LabelOptions): void {
    if (scene.orbits.length === 0) return;
    ctx.font = `600 9.5px ${this.palette.fonts.mono}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.letterSpacing = "1.5px";
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = css(this.palette.void, 0.85);
    ctx.fillStyle = css(this.palette.blue300);
    for (const { at, text, light, box } of orbitNames(scene, camera)) {
      let room = FADE;
      for (const area of taken) room = Math.min(room, distance(box, area));
      if (room <= 0) continue;
      ctx.globalAlpha = (light * 0.8 * room) / FADE;
      ctx.strokeText(text, at.x + 0.75, at.y);
      ctx.fillText(text, at.x + 0.75, at.y);
    }
    ctx.letterSpacing = "0px";
    ctx.globalAlpha = 1;
  }

  private write(ctx: CanvasRenderingContext2D, actor: StarActor, label: Shown, camera: Camera, alpha: number): void {
    const { palette } = this;
    const { side, text } = label;
    const p = camera.toScreen(actor);
    const r = extentOf(actor, actor.radius, bodyScale(camera.zoom));
    const box = boxOf(side, p.x, p.y, r, text.width, text.height);
    const start = (length: number) =>
      side === "right" ? box.x0 : side === "left" ? box.x1 - length : (box.x0 + box.x1 - length) / 2;
    const bright = actor.star.hop === 0 || actor.emphasis > 0.3;
    const named = actor.kind !== "address" || actor.landmark || actor.star.hub;

    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.lineWidth = 3.5;
    // The dark edge keeps text readable over flows. Dimmed labels do without: it would show as a smudge.
    ctx.strokeStyle = css(palette.void);
    const edge = actor.dim < 0.7 ? 0.82 * (1 - actor.dim) ** 2 : 0;
    const put = (value: string, font: string, x: number, y: number, color: Rgb) => {
      ctx.font = font;
      if (edge > 0) {
        ctx.globalAlpha = alpha * edge;
        ctx.strokeText(value, x, y);
      }
      ctx.globalAlpha = alpha;
      ctx.fillStyle = css(color);
      ctx.fillText(value, x, y);
    };
    const x = start(text.nameWidth);
    const y = box.y0 + 10;
    if (text.letter) put(text.letter, this.letterFont, x, y, bright ? palette.text1 : palette.blue300);
    put(text.name, text.font, x + text.lead, y, bright ? palette.text1 : named ? palette.text2 : palette.text3);
    if (text.detail) {
      const color = bright ? palette.text2 : palette.text3;
      put(text.detail, this.detailFont, start(text.detailWidth), y + DETAIL_LINE, color);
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
    for (const { at, value, progress } of announcements) {
      const p = camera.toScreen(at);
      const text = `${formatFlux(value, { compact: true, decimals: value < EXACT ? 2 : 0 })} FLUX`;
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

/** Pixels from the middle of a star to the outside of whatever is drawn around it. */
function extentOf({ star, fleet, size, landmark }: StarActor, radius: number, scale: number): number {
  const body = footprint(radius, fleet, size);
  if (star.busy) return (body + DOTS * size) * scale + 2;
  return Math.max(body, landmark ? radius + FRAME * size : 0) * scale;
}

function boxOf(side: Side, x: number, y: number, r: number, width: number, height: number): Rect {
  const gap = 5;
  if (side === "below") return { x0: x - width / 2, x1: x + width / 2, y0: y + r + gap, y1: y + r + gap + height };
  if (side === "above") return { x0: x - width / 2, x1: x + width / 2, y0: y - r - gap - height, y1: y - r - gap };
  if (side === "right")
    return { x0: x + r + gap + 1, x1: x + r + gap + 1 + width, y0: y - height / 2, y1: y + height / 2 };
  return { x0: x - r - gap - 1 - width, x1: x - r - gap - 1, y0: y - height / 2, y1: y + height / 2 };
}

/** From here on a name is worth covering something else for. */
const IMPORTANT = 400;
/** Of those the centre dealt with most, this many are named before everyone else, and these before all without a role. */
const FIRST = 2;
const LARGEST = 6;
/** Where a letter stands in that order. */
const among = (letter = "") => (letter ? LETTERS.indexOf(letter) : LETTERS.length);

/** How much a star deserves a name: by its role, and without one by what can be seen of it. */
function importance({ star, kind, goal, fleet, landmark }: StarActor, letter?: string): number {
  // Whatever is highlighted goes before everything else, and then the trail that leads to it.
  const lit = (goal.emphasis >= 1 ? 4000 : goal.emphasis > 0 ? 2000 : 0) - goal.dim * 300;
  if (star.hop === 0) return lit + 1000;
  if (among(letter) < FIRST) return lit + 950 - among(letter);
  if (landmark || kind === "protocol" || kind === "shielded") return lit + 900 + goal.radius;
  if (among(letter) < LARGEST) return lit + 800 - among(letter);
  const extras = (star.hub ? 400 : 0) + (kind === "fold" ? 60 : 0) + (fleetSize(fleet) > 0 ? 30 : 0);
  return lit + extras + goal.radius * 4 - star.hop * 45;
}

const OUTWARD = [
  ["left", "right"],
  ["above", "below"],
] as const satisfies readonly (readonly Side[])[];
/** Money runs into the centre from one side and out on the other, so its name is where neither is, if there is room. */
const CENTRE = [
  [
    ["below", "above"],
    ["right", "left"],
  ],
  [
    ["right", "left"],
    ["below", "above"],
  ],
] as const satisfies readonly (readonly (readonly Side[])[])[];
/** The special stars lie on the line between the two halves. */
const kindIsAxial = ({ kind }: StarActor) => kind === "protocol" || kind === "shielded";

interface OrbitName {
  at: Point;
  text: string;
  light: number;
  box: Rect;
}

/** Where the names of the orbits go: in a gap at the top of a full circle, or before an arc begins. */
function orbitNames({ orbits, middle, stretch, snapshot }: Scene, camera: Camera): OrbitName[] {
  const names: OrbitName[] = [];
  if (!snapshot) return names;
  const plane = { middle, stretch, axis: snapshot.layout.axis };
  let crowded = false;
  for (const { hop, half, radius, from, light, sweep, whole } of orbits) {
    // Both halves of a circle share one name.
    if (whole && half > 0) continue;
    const at = camera.toScreen(onOrbit(plane, half, from, radius));
    if (!whole) {
      const next = camera.toScreen(onOrbit(plane, half, from + 0.02, radius));
      const length = Math.hypot(at.x - next.x, at.y - next.y) || 1;
      at.x += ((at.x - next.x) / length) * 30;
      at.y += ((at.y - next.y) / length) * 9;
    }
    const box = { x0: at.x - 27, y0: at.y - 7, x1: at.x + 27, y1: at.y + 7 };
    crowded ||= names.some((name) => hits(name.box, box));
    names.push({ at, text: hop === 1 ? "1 HOP" : `${hop} HOPS`, light: light * sweep, box });
  }
  // Where they stand close together the numbers have to do.
  if (crowded) {
    for (const name of names) {
      name.text = name.text.charAt(0);
      name.box.x0 += 20;
      name.box.x1 -= 20;
    }
  }
  return names;
}
