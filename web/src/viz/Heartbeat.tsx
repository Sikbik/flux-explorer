/**
 * The network's heartbeat: every FluxNode as one hexagon, in payment queue order. With each block
 * the confirming nodes pulse, the three paid nodes flash and go to the back of their queue, and
 * the queue visibly advances.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useBlockEvents, useLive } from "@/app/live";
import { LATE_BLOCKS, useUpkeep } from "@/app/upkeep";
import { TIER_INFO } from "@/chain/protocol";
import { formatCount } from "@/chain/units";
import { type BlockSummary, type NodeEntry, type Registry, TIERS, type Tier } from "@/data/contract";
import { useElementSize, useOnScreen, useReducedMotion } from "@/lib/hooks";
import { cx, HexMark, shorten, tierColor } from "@/ui/primitives";
import s from "./heartbeat.module.css";

const SQRT3 = Math.sqrt(3);
/** Space around the field for the ring on the next node of each queue. */
const PAD = 3;
const EMISSIVE: Record<Tier, string> = { cumulus: "#36d3ff", nimbus: "#c77dff", stratus: "#ffc857" };
const INK: Record<Tier, string> = { cumulus: "#00a3cb", nimbus: "#9a52ce", stratus: "#be8900" };

interface Group {
  tier: Tier;
  x: number;
  cols: number;
  count: number;
}

interface Layout {
  r: number;
  rows: number;
  height: number;
  groups: Group[];
}

function layoutFor(width: number, counts: Record<Tier, number>, target: number): Layout {
  const centred = (groups: Group[], used: number) => {
    const offset = Math.max(PAD, (width - used) / 2);
    return groups.map((g) => ({ ...g, x: g.x + offset }));
  };
  const gap = 18;
  for (let r = 7; r >= 1.6; r -= 0.2) {
    const rows = Math.max(1, Math.floor((target - r) / (SQRT3 * r)));
    let x = 0;
    const groups: Group[] = TIERS.map((tier) => {
      const cols = Math.ceil(counts[tier] / rows);
      const group = { tier, x, cols, count: counts[tier] };
      x += cols * 1.5 * r + 0.5 * r + gap;
      return group;
    });
    if (x - gap <= width - PAD * 2) {
      return {
        r,
        rows,
        height: Math.ceil(rows * SQRT3 * r + SQRT3 * r * 0.5) + PAD * 2,
        groups: centred(groups, x - gap),
      };
    }
  }
  const r = 1.6;
  const rows = Math.ceil((counts.cumulus + counts.nimbus + counts.stratus) / Math.max(1, width / (1.5 * r))) + 1;
  let x = 0;
  const groups = TIERS.map((tier) => {
    const cols = Math.ceil(counts[tier] / rows);
    const group = { tier, x, cols, count: counts[tier] };
    x += cols * 1.5 * r + 0.5 * r + gap;
    return group;
  });
  return { r, rows, height: Math.ceil(rows * SQRT3 * r + SQRT3 * r) + PAD * 2, groups: centred(groups, x - gap) };
}

function position(layout: Layout, group: Group, index: number): [number, number] {
  const col = Math.floor(index / layout.rows);
  const row = index % layout.rows;
  const x = group.x + layout.r + col * 1.5 * layout.r;
  const y = PAD + (row + 0.5) * SQRT3 * layout.r + (col % 2 ? (SQRT3 / 2) * layout.r : 0);
  return [x, y];
}

function hexPath(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 3) * i;
    const px = x + r * Math.cos(a);
    const py = y + r * Math.sin(a);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

/** One pre-rendered hexagon per colour, so thousands of cells are cheap image copies. */
function sprite(color: string, r: number, dpr: number): HTMLCanvasElement {
  const size = Math.ceil(r * 2 * dpr) + 2;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.scale(dpr, dpr);
  ctx.fillStyle = color;
  hexPath(ctx, size / dpr / 2, size / dpr / 2, Math.max(0.8, r - Math.max(0.5, r * 0.14)));
  ctx.fill();
  return canvas;
}

type Queues = Record<Tier, string[]>;

/** Sends the nodes a block paid to the back of their queues, and says which they are. */
function pay(queues: Queues, { payouts }: BlockSummary): string[] {
  return payouts.flatMap(({ role, node }) => {
    if (!node || (role !== "cumulus" && role !== "nimbus" && role !== "stratus")) return [];
    const at = queues[role].indexOf(node.collateral);
    if (at >= 0) queues[role].push(...queues[role].splice(at, 1));
    return node.collateral;
  });
}

interface Pulse {
  kind: "confirm" | "paid";
  start: number;
}

interface Hover {
  node: NodeEntry;
  rank: number;
  x: number;
  y: number;
}

export function Heartbeat({
  registry,
  height = 230,
  onSelect,
}: {
  registry: Registry;
  height?: number;
  onSelect: (collateral: string) => void;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const { width } = useElementSize(wrap);
  const visible = useOnScreen(wrap);
  const reduced = useReducedMotion();
  const [hover, setHover] = useState<Hover | null>(null);

  const nodes = useMemo(() => new Map(registry.nodes.map((n) => [n.collateral, n])), [registry]);
  const counts = useMemo(() => {
    const c: Record<Tier, number> = { cumulus: 0, nimbus: 0, stratus: 0 };
    for (const n of registry.nodes) c[n.tier]++;
    return c;
  }, [registry]);
  const upkeep = useUpkeep(registry);
  const late = useMemo(() => new Set(registry.nodes.filter(upkeep.late).map((n) => n.collateral)), [registry, upkeep]);

  // The queues, advanced block by block until the next registry snapshot replaces them.
  const queues = useRef<Queues>({ cumulus: [], nimbus: [], stratus: [] });
  const previous = useRef<Map<string, number>>(new Map());
  const pulses = useRef<Map<string, Pulse>>(new Map());
  const shiftStart = useRef(0);
  const redraw = useRef<() => void>(() => {});

  useEffect(() => {
    for (const tier of TIERS) {
      queues.current[tier] = registry.nodes
        .filter((n) => n.tier === tier)
        .sort((a, b) => a.rank - b.rank)
        .map((n) => n.collateral);
    }
    // Blocks that came while the list was on its way have paid theirs already.
    for (const { block } of useLive.getState().recent.toReversed()) {
      if (block.height > registry.height) pay(queues.current, block);
    }
    previous.current = new Map();
    redraw.current();
  }, [registry]);

  useBlockEvents((event) => {
    const now = performance.now();
    const before = new Map<string, number>();
    for (const tier of TIERS) {
      queues.current[tier].forEach((id, i) => {
        before.set(id, i);
      });
    }
    // Only the newest block lights up, also when several come at once after an interruption.
    pulses.current.clear();
    for (const id of pay(queues.current, event.block)) pulses.current.set(id, { kind: "paid", start: now });
    for (const node of event.confirms) pulses.current.set(node.collateral, { kind: "confirm", start: now });
    previous.current = before;
    shiftStart.current = now;
    redraw.current();
  });

  const layout = useMemo(() => (width > 0 ? layoutFor(width, counts, height) : null), [width, counts, height]);

  useEffect(() => {
    const element = canvas.current;
    if (!element || !layout || !visible) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    element.width = Math.round(width * dpr);
    element.height = Math.round(layout.height * dpr);
    const ctx = element.getContext("2d");
    if (!ctx) return;

    const base: Record<Tier, HTMLCanvasElement> = {
      cumulus: sprite(`${INK.cumulus}59`, layout.r, dpr),
      nimbus: sprite(`${INK.nimbus}59`, layout.r, dpr),
      stratus: sprite(`${INK.stratus}59`, layout.r, dpr),
    };
    const bright: Record<Tier, HTMLCanvasElement> = {
      cumulus: sprite(EMISSIVE.cumulus, layout.r, dpr),
      nimbus: sprite(EMISSIVE.nimbus, layout.r, dpr),
      stratus: sprite(EMISSIVE.stratus, layout.r, dpr),
    };
    const risk = sprite("#ff9a3dcc", layout.r, dpr);
    const white = sprite("#ffffff", layout.r, dpr);

    const blit = (image: HTMLCanvasElement, x: number, y: number) =>
      ctx.drawImage(image, Math.round(x * dpr - image.width / 2), Math.round(y * dpr - image.height / 2));

    let frame = 0;
    const draw = (time: number) => {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, element.width, element.height);
      const t = reduced ? 1 : Math.min(1, (time - shiftStart.current) / 700);
      const ease = 1 - (1 - t) ** 3;
      let animating = t < 1 && previous.current.size > 0;

      for (const group of layout.groups) {
        const queue = queues.current[group.tier];
        for (let i = 0; i < queue.length; i++) {
          const id = queue[i]!;
          let [x, y] = position(layout, group, i);
          const from = previous.current.get(id);
          if (t < 1 && from !== undefined && from !== i && pulses.current.get(id)?.kind !== "paid") {
            const [fx, fy] = position(layout, group, from);
            x = fx + (x - fx) * ease;
            y = fy + (y - fy) * ease;
          }
          blit(late.has(id) ? risk : base[group.tier], x, y);
          const pulse = pulses.current.get(id);
          if (pulse) {
            const age = (time - pulse.start) / (pulse.kind === "paid" ? 6000 : 3500);
            if (age >= 1) pulses.current.delete(id);
            else {
              animating = true;
              ctx.globalAlpha = Math.max(0, 1 - age);
              blit(pulse.kind === "paid" && age < 0.12 ? white : bright[group.tier], x, y);
              ctx.globalAlpha = 1;
              if (pulse.kind === "paid" && !reduced) {
                const ring = Math.min(1, ((time - pulse.start) % 1500) / 1500);
                ctx.strokeStyle = EMISSIVE[group.tier];
                ctx.globalAlpha = (1 - ring) * (1 - age);
                ctx.lineWidth = dpr * 1.2;
                ctx.beginPath();
                ctx.arc(x * dpr, y * dpr, (layout.r + ring * 16) * dpr, 0, Math.PI * 2);
                ctx.stroke();
                ctx.globalAlpha = 1;
              }
            }
          }
          if (i === 0) {
            ctx.strokeStyle = "#ffffff";
            ctx.lineWidth = dpr * 1.2;
            ctx.save();
            ctx.scale(dpr, dpr);
            ctx.lineWidth = 1.2;
            hexPath(ctx, x, y, layout.r + 1);
            ctx.stroke();
            ctx.restore();
          }
        }
      }
      return animating;
    };

    const tick = (time: number) => {
      const again = draw(time);
      frame = again ? requestAnimationFrame(tick) : 0;
    };
    redraw.current = () => {
      if (!frame) frame = requestAnimationFrame(tick);
    };
    redraw.current();
    return () => {
      cancelAnimationFrame(frame);
      redraw.current = () => {};
    };
  }, [layout, width, visible, reduced, late]);

  const nodeAt = (x: number, y: number): Hover | null => {
    if (!layout) return null;
    for (const group of layout.groups) {
      const col = Math.round((x - group.x - layout.r) / (1.5 * layout.r));
      if (col < -1 || col > group.cols) continue;
      let best: Hover | null = null;
      let bestDistance = (layout.r * 1.1) ** 2;
      for (let c = col - 1; c <= col + 1; c++) {
        if (c < 0 || c >= group.cols) continue;
        const row = Math.round((y - PAD) / (SQRT3 * layout.r) - 0.5 - (c % 2 ? 0.5 : 0));
        for (let rr = row - 1; rr <= row + 1; rr++) {
          const i = c * layout.rows + rr;
          if (rr < 0 || rr >= layout.rows || i >= queues.current[group.tier].length) continue;
          const [px, py] = position(layout, group, i);
          const d = (px - x) ** 2 + (py - y) ** 2;
          if (d < bestDistance) {
            const node = nodes.get(queues.current[group.tier][i]!);
            if (node) {
              best = { node, rank: i, x: px, y: py };
              bestDistance = d;
            }
          }
        }
      }
      if (best) return best;
    }
    return null;
  };

  return (
    <div className={s.wrap} ref={wrap}>
      {/* Wide screens put each name over its queue; narrow ones just list them. */}
      <div className={cx(s.heads, layout && width >= 640 && s.aligned)}>
        {TIERS.map((tier, i) => (
          <span key={tier} className={s.head} style={width >= 640 ? { left: layout?.groups[i]?.x } : undefined}>
            <HexMark color={tierColor(tier)} />
            <strong>{TIER_INFO[tier].name}</strong>
            <span className="muted">{formatCount(counts[tier])}</span>
          </span>
        ))}
      </div>
      <div className={s.plot} style={{ height: layout?.height ?? height }}>
        <canvas
          ref={canvas}
          className={cx(s.canvas, hover && s.pointer)}
          style={{ width, height: layout?.height ?? height }}
          role="img"
          aria-label={`Payment queues of ${formatCount(registry.nodes.length)} FluxNodes. Of these, ${formatCount(late.size)} must confirm within ${LATE_BLOCKS} blocks.`}
          onPointerMove={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            setHover(nodeAt(event.clientX - box.left, event.clientY - box.top));
          }}
          onPointerLeave={() => setHover(null)}
          onClick={() => hover && onSelect(hover.node.collateral)}
        />
        {hover && (
          <div
            className={s.tip}
            style={{
              left: Math.min(Math.max(hover.x, 110), width - 110),
              top: hover.y,
            }}
          >
            <span className={s.tipTier}>
              <HexMark color={tierColor(hover.node.tier)} />
              {TIER_INFO[hover.node.tier].name}
            </span>
            <span className="mono">{hover.node.ip || shorten(hover.node.collateral)}</span>
            <span className="muted">
              {hover.rank === 0 ? "Paid in the next block" : `${formatCount(hover.rank + 1)} in the queue`}
            </span>
            {late.has(hover.node.collateral) && <span className={s.tipRisk}>Due to confirm soon or expire</span>}
          </div>
        )}
      </div>
      <ul className={s.key}>
        <li>
          <span className={s.keyNext} /> Next to be paid
        </li>
        <li>
          <span className={s.keyPulse} /> Confirmed or paid in the latest block
        </li>
        <li>
          <span className={s.keyRisk} /> Must confirm within {LATE_BLOCKS} blocks
        </li>
      </ul>
    </div>
  );
}
