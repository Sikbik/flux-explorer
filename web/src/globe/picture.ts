/**
 * A still picture of the globe, for a browser that can't draw it in 3D or would hold up the page with it. It needs
 * no graphics card: the land as dots on a plain canvas, and on it the towers of FluxNodes, all as the 3D globe has
 * them when it rests.
 */
import type { Land } from "./land";
import { toVector, type Vec3 } from "./lattice";
import type { Layout } from "./sites";
import { AXIS_TILT, FILL, FOV, MOST_INSET, REST_LAT, REST_LON } from "./view";

const RAD = Math.PI / 180;
/** Shades of the land, from the dark side to the light one. */
const SHADES = 7;

/** The accent colours of the design tokens that the picture uses, from deep to light. */
export const BLUES = [900, 800, 700, 600, 500, 400, 200] as const;

/** All of them as `#rrggbb`. */
export interface PictureColors {
  blue: Record<(typeof BLUES)[number], string>;
  /** cumulus, nimbus, stratus */
  tiers: readonly [string, string, string];
}

export interface Picture {
  /** CSS pixels */
  width: number;
  height: number;
  /** CSS pixels at the left that the page covers */
  left: number;
  land: Land | null;
  layout: Layout;
  /** nodes to put a ring around, such as those that the newest block paid */
  marks: readonly { id: string; color: string }[];
  colors: PictureColors;
}

/** Where a point of the planet is on the canvas, and whether the planet hides it. */
export interface Spot {
  x: number;
  y: number;
  hidden: boolean;
}

/** The resting view: turns points, in planet radii from the centre, into places on a canvas of this size. */
export function restingView(width: number, height: number, left: number) {
  const inset = left * Math.min(1, (width * MOST_INSET) / Math.max(1, left));
  const radius = (Math.min(width - inset, height) * FILL) / 2;
  // Planet radii between the eye and the centre of the planet, from where it fills just as much of the view.
  const eye = Math.hypot(1, height / 2 / (radius * Math.tan((FOV * RAD) / 2)));
  const cx = inset + (width - inset) / 2;
  const cy = height / 2;
  const out = toVector(REST_LAT, REST_LON);
  const east: Vec3 = [Math.cos(REST_LON * RAD), 0, -Math.sin(REST_LON * RAD)];
  const north = cross(out, east);
  const c = Math.cos(AXIS_TILT);
  const s = Math.sin(AXIS_TILT);
  const up: Vec3 = [north[0] * c - east[0] * s, north[1] * c - east[1] * s, north[2] * c - east[2] * s];
  const right = cross(up, out);
  const reach = radius * Math.sqrt(eye * eye - 1);
  return {
    cx,
    cy,
    radius,
    right,
    up,
    out,
    place(x: number, y: number, z: number): Spot {
      const depth = x * out[0] + y * out[1] + z * out[2];
      const across = x * right[0] + y * right[1] + z * right[2];
      const above = x * up[0] + y * up[1] + z * up[2];
      const scale = reach / (eye - depth);
      // Behind the horizon, and not high enough to look over it.
      const hidden = depth * eye < 1 && Math.hypot(across, above) * scale < radius;
      return { x: cx + across * scale, y: cy - above * scale, hidden };
    },
  };
}

export function drawPicture(ctx: CanvasRenderingContext2D, picture: Picture): void {
  const { width, height, left, land, layout, marks, colors } = picture;
  const { blue, tiers } = colors;
  const view = restingView(width, height, left);
  const { cx, cy, radius: r } = view;
  ctx.clearRect(0, 0, width, height);
  if (r <= 0) return;
  ctx.save();

  // The air: light from the upper left, thinning out all around.
  for (const [shift, reach, color, alpha] of [
    [0.05, 1.3, blue[600], 0.6],
    [0.015, 1.06, blue[400], 0.85],
  ] as const) {
    const air = ctx.createRadialGradient(
      cx - shift * r,
      cy - shift * r,
      r * 0.97,
      cx - shift * r,
      cy - shift * r,
      r * reach,
    );
    air.addColorStop(0, ink(color, alpha));
    air.addColorStop(1, ink(color, 0));
    ctx.fillStyle = air;
    ctx.fillRect(0, 0, width, height);
  }

  // The planet: dark glass, a little bluer towards the light.
  const disc = new Path2D();
  disc.arc(cx, cy, r, 0, Math.PI * 2);
  const glass = ctx.createRadialGradient(cx - r * 0.5, cy - r * 0.55, r * 0.1, cx, cy, r);
  glass.addColorStop(0, ink(blue[900], 0.62));
  glass.addColorStop(0.8, ink(blue[900], 0.28));
  glass.addColorStop(1, ink(blue[800], 0.55));
  ctx.fillStyle = "black";
  ctx.fill(disc);
  ctx.fillStyle = glass;
  ctx.fill(disc);

  // Parallels and meridians, every 30 degrees.
  const lines = new Path2D();
  const line = (at: (t: number) => Vec3) => {
    let down = false;
    for (let t = 0; t <= 360; t += 4) {
      const spot = view.place(...at(t));
      if (spot.hidden) down = false;
      else if (down) lines.lineTo(spot.x, spot.y);
      else {
        lines.moveTo(spot.x, spot.y);
        down = true;
      }
    }
  };
  for (let lat = -60; lat <= 60; lat += 30) line((t) => toVector(lat, t));
  for (let lon = 0; lon < 180; lon += 30) line((t) => toVector(t < 180 ? t - 90 : 270 - t, t < 180 ? lon : lon + 180));
  ctx.strokeStyle = ink(blue[500], 0.2);
  ctx.lineWidth = 0.7;
  ctx.stroke(lines);

  // The land: every fourth cell of the honeycomb, larger at the shore, lighter towards the light.
  if (land) {
    const shades = Array.from({ length: SHADES }, () => new Path2D());
    const pitch = land.pitch[1] * r;
    for (let n = 0; n < land.counts[1]; n++) {
      const x = land.cells[n * 4]!;
      const y = land.cells[n * 4 + 1]!;
      const z = land.cells[n * 4 + 2]!;
      const spot = view.place(x, y, z);
      if (spot.hidden) continue;
      const shore = Math.exp((land.info[n * 4]! / 255) * -3.6);
      const across = x * view.right[0] + y * view.right[1] + z * view.right[2];
      const above = x * view.up[0] + y * view.up[1] + z * view.up[2];
      const lit = 0.5 + 0.36 * (above - across);
      const shade = Math.min(SHADES - 1, Math.max(0, Math.floor(lit * (0.62 + 0.38 * shore) * SHADES)));
      const size = pitch * (0.27 + 0.1 * shore);
      const dots = shades[shade]!;
      dots.moveTo(spot.x + size, spot.y);
      dots.arc(spot.x, spot.y, size, 0, Math.PI * 2);
    }
    shades.forEach((dots, n) => {
      const t = n / (SHADES - 1);
      const alpha = 0.5 + 0.45 * t;
      ctx.fillStyle = t < 0.5 ? ink(blue[700], alpha, blue[600], t * 2) : ink(blue[600], alpha, blue[400], t * 2 - 1);
      ctx.fill(dots);
    });
  }

  // The edge that catches the light.
  const edge = ctx.createLinearGradient(cx - r * 0.7, cy - r * 0.7, cx + r * 0.7, cy + r * 0.7);
  edge.addColorStop(0, ink(blue[200], 0.9));
  edge.addColorStop(0.45, ink(blue[500], 0.9));
  edge.addColorStop(1, ink(blue[800], 0.9));
  ctx.strokeStyle = edge;
  ctx.lineWidth = 1.4;
  ctx.stroke(disc);

  // The nodes: a tower for every place, cumulus at its foot and stratus at its crown.
  const towers = layout.sites
    .map((site) => ({ site, foot: view.place(...site.position), top: 1 + Math.max(site.height, 0.004) }))
    .filter(({ foot }) => !foot.hidden)
    .sort((a, b) => a.foot.y - b.foot.y);
  ctx.lineCap = "round";
  const thick = Math.min(1, Math.max(0.6, r / 320));
  for (const { site, foot, top } of towers) {
    const [px, py, pz] = site.position;
    const nodes = site.nodes.length;
    let below = 0;
    let from = foot;
    site.tiers.forEach((count, tier) => {
      if (count === 0) return;
      below += count;
      const h = 1 + (top - 1) * (below / nodes);
      const to = view.place(px * h, py * h, pz * h);
      // A wide faint stroke under the narrow one is its glow.
      for (const [wide, alpha] of [
        [6, 0.16],
        [2.2, 1],
      ] as const) {
        ctx.strokeStyle = ink(tiers[tier]!, alpha);
        ctx.lineWidth = wide * thick;
        ctx.beginPath();
        ctx.moveTo(from.x, from.y);
        ctx.lineTo(to.x, to.y);
        ctx.stroke();
      }
      from = to;
    });
  }

  ctx.lineWidth = 1.5;
  for (const { id, color } of marks) {
    const n = layout.index.get(id);
    if (n === undefined) continue;
    const spot = view.place(layout.position[n * 3]!, layout.position[n * 3 + 1]!, layout.position[n * 3 + 2]!);
    if (spot.hidden) continue;
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.arc(spot.x, spot.y, 9, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

/** A colour, `#rrggbb`, with this opacity, and `t` of the way to another one. */
function ink(color: string, alpha: number, other = color, t = 0): string {
  const part = (at: number) => {
    const from = Number.parseInt(color.slice(at, at + 2), 16);
    return Math.round(from + (Number.parseInt(other.slice(at, at + 2), 16) - from) * t);
  };
  return `rgba(${part(1)}, ${part(3)}, ${part(5)}, ${alpha})`;
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
