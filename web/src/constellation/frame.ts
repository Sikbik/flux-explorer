/**
 * The edge of the chart. Two graduated rules slide with the map, and the centre and the selected star
 * are projected onto them with hairlines, the way a survey plate locates its objects.
 */
import type { Camera } from "./camera";
import type { Rect } from "./labels";
import type { Point } from "./layout";
import { css, type Palette } from "./palette";

/** Screen pixels between ticks, within a factor of two; every sixth is long. */
const TICK = 8;
const LONG = 6;

export interface FrameMarks {
  centre: Point | null;
  /** the selected star, and how strongly to show its lines */
  target: { at: Point; strength: number } | null;
  /** the rule on the right: where it stands and which stretch of the height it covers */
  right: { x: number; from: number; to: number };
  /** areas with text of their own, which hairlines do not cross */
  taken: readonly Rect[];
}

export function drawFrame(ctx: CanvasRenderingContext2D, camera: Camera, palette: Palette, marks: FrameMarks): void {
  const { zoom } = camera;
  const width = Math.round(marks.right.x);
  const { from, to } = marks.right;
  // Ticks sit at round map coordinates, and double or halve as the zoom passes a power of two.
  const step = (TICK / zoom) * 2 ** (Math.log2(zoom) - Math.floor(Math.log2(zoom)));
  const gap = step * zoom;
  const rule = (origin: number, length: number, mark: (at: number, long: boolean) => void) => {
    const first = Math.ceil(-origin / gap);
    const last = Math.floor((length - origin) / gap);
    for (let i = first; i <= last; i++) mark(Math.round(origin + i * gap) + 0.5, i % LONG === 0);
  };
  const zero = camera.toScreen({ x: 0, y: 0 });

  ctx.lineWidth = 1;
  for (const long of [false, true]) {
    ctx.beginPath();
    rule(zero.x, width, (x, isLong) => {
      if (isLong !== long) return;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, long ? 9 : 4);
    });
    rule(zero.y, to, (y, isLong) => {
      if (isLong !== long || y < from) return;
      ctx.moveTo(width, y);
      ctx.lineTo(width - (long ? 9 : 4), y);
    });
    ctx.strokeStyle = css(palette.blue400, long ? 0.5 : 0.24);
    ctx.stroke();
  }

  const { centre, target } = marks;
  if (centre) {
    ctx.beginPath();
    hexagon(ctx, centre.x, 6, 4);
    if (centre.y > from && centre.y < to) hexagon(ctx, width - 6, centre.y, 4);
    ctx.fillStyle = css(palette.blue300, 0.9);
    ctx.fill();
  }
  if (target && target.strength > 0.01) {
    const { at, strength } = target;
    const x = Math.round(at.x) + 0.5;
    const y = Math.round(at.y) + 0.5;
    // Hairlines stop short of the star, so its reticle stays clear, and pass behind text.
    ctx.save();
    for (const r of marks.taken) {
      ctx.beginPath();
      ctx.rect(0, 0, camera.width, camera.height);
      ctx.rect(r.x0 - 6, r.y0 - 6, r.x1 - r.x0 + 12, r.y1 - r.y0 + 12);
      ctx.clip("evenodd");
    }
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, y - 30);
    ctx.moveTo(x + 30, y);
    ctx.lineTo(width, y);
    ctx.strokeStyle = css(palette.text1, 0.2 * strength);
    ctx.stroke();
    ctx.restore();
    ctx.beginPath();
    ctx.moveTo(x - 5, 0);
    ctx.lineTo(x + 5, 0);
    ctx.lineTo(x, 8);
    ctx.moveTo(width, y - 5);
    ctx.lineTo(width, y + 5);
    ctx.lineTo(width - 8, y);
    ctx.fillStyle = css(palette.text1, 0.95 * strength);
    ctx.fill();
  }
}

function hexagon(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  for (let i = 0; i < 6; i++) {
    const a = Math.PI / 6 + (i * Math.PI) / 3;
    const px = x + r * Math.cos(a);
    const py = y + r * Math.sin(a);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}
