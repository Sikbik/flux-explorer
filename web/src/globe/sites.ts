/**
 * Where every node is drawn. Nodes that share a place (many share one data centre) stack into a tower
 * of hexagonal chips standing on their honeycomb cell: one chip is one node, the same size everywhere,
 * so a tower's volume is its count. Tiers sit in bands, cumulus at the foot and stratus at the crown.
 */
import { bearing } from "./land";
import { nearestCell, toVector, type Vec3 } from "./lattice";
import type { GlobeNode } from "./types";

/** Lattice the sites snap to: the same cells as the land. */
export const SITE_FREQUENCY = 192;

/** Distance between neighbouring columns, and between layers (planet radii). */
export const COLUMN_PITCH = 0.0028;
export const LAYER_PITCH = 0.0018;
/** How many layers the inner columns lead the next ring by. */
const STEP = 7;
const GROUND = 0.0022;

export const TIER_INDEX = { cumulus: 0, nimbus: 1, stratus: 2 } as const;

export interface Site {
  position: Vec3;
  tangent: Vec3;
  /** indices into the node arrays, foot of the tower first */
  nodes: number[];
  /** tower height and radius, planet radii */
  height: number;
  radius: number;
  tiers: [number, number, number];
}

export interface Layout {
  count: number;
  ids: string[];
  tier: Uint8Array;
  /** per node: centre of its chip */
  position: Float32Array;
  /** per node: bearing of its hexagon at that point */
  turn: Float32Array;
  /** per node: how many chips share its layer */
  peers: Uint8Array;
  site: Uint32Array;
  sites: Site[];
  index: Map<string, number>;
}

interface Slot {
  layer: number;
  ring: number;
  q: number;
  r: number;
}

const COLUMNS: Slot[] = hexRings(1);

function hexRings(rings: number): Slot[] {
  const out: Slot[] = [{ layer: 0, ring: 0, q: 0, r: 0 }];
  const directions = [
    [1, 0],
    [0, 1],
    [-1, 1],
    [-1, 0],
    [0, -1],
    [1, -1],
  ] as const;
  for (let ring = 1; ring <= rings; ring++) {
    let q = 0;
    let r = -ring;
    for (const [dq, dr] of directions) {
      for (let n = 0; n < ring; n++) {
        out.push({ layer: 0, ring, q, r });
        q += dq;
        r += dr;
      }
    }
  }
  return out;
}

const towers = new Map<number, readonly Slot[]>();

/**
 * The slots a tower of `count` chips fills, lowest first. Inner columns lead the outer ones by STEP
 * layers, which gives large sites a stepped silhouette and keeps small ones a single slim column.
 */
export function towerSlots(count: number): readonly Slot[] {
  const known = towers.get(count);
  if (known) return known;
  let top = 1;
  const capacity = (layers: number) =>
    COLUMNS.reduce((sum, column) => sum + Math.max(0, layers - column.ring * STEP), 0);
  while (capacity(top) < count) top++;
  const slots: Slot[] = [];
  for (const column of COLUMNS) {
    for (let layer = 0; layer < top - column.ring * STEP; layer++) slots.push({ ...column, layer });
  }
  slots.sort((a, b) => a.layer - b.layer || a.ring - b.ring);
  // The highest layer may be ragged: drop the surplus from the outside in, never the centre column.
  let surplus = slots.length - count;
  for (let n = slots.length - 1; n >= 0 && surplus > 0; n--) {
    const slot = slots[n]!;
    if (slot.ring > 0 && slot.layer === top - 1 - slot.ring * STEP) {
      slots.splice(n, 1);
      surplus--;
    }
  }
  slots.length = Math.min(slots.length, count);
  towers.set(count, slots);
  return slots;
}

/** Spreads ids evenly over the numbers (FNV-1a). */
function scramble(id: string): number {
  let h = 0x811c9dc5;
  for (let n = 0; n < id.length; n++) h = Math.imul(h ^ id.charCodeAt(n), 0x01000193);
  return h >>> 0;
}

/**
 * Places every node. Nodes come out in an order of their own: where sites crowd together the last one
 * drawn is the one seen, so a list sorted by tier would show its last tier only. The order depends on
 * the ids alone, which keeps it the same from one list to the next.
 */
export function layoutNodes(input: readonly GlobeNode[]): Layout {
  const known = new Map<string, { node: GlobeNode; order: number }>();
  for (const node of input) {
    if (!Number.isFinite(node.lat) || !Number.isFinite(node.lon) || known.has(node.id)) continue;
    known.set(node.id, { node, order: scramble(node.id) });
  }
  const nodes = [...known.values()]
    .sort((a, b) => a.order - b.order || (a.node.id < b.node.id ? -1 : 1))
    .map(({ node }) => node);
  const index = new Map(nodes.map((node, n) => [node.id, n]));
  const count = nodes.length;
  const tier = new Uint8Array(count);
  const position = new Float32Array(count * 3);
  const turn = new Float32Array(count);
  const site = new Uint32Array(count);
  const peers = new Uint8Array(count);

  const places = new Map<string, number>();
  const cells = new Map<number, number>();
  const sites: Site[] = [];
  nodes.forEach((node, n) => {
    tier[n] = TIER_INDEX[node.tier] ?? 0;
    const place = `${node.lat},${node.lon}`;
    let at = places.get(place);
    if (at === undefined) {
      const cell = nearestCell(toVector(clampLat(node.lat), node.lon), SITE_FREQUENCY);
      at = cells.get(cell.key);
      if (at === undefined) {
        at = sites.length;
        cells.set(cell.key, at);
        sites.push({
          position: cell.position,
          tangent: cell.tangent,
          nodes: [],
          height: 0,
          radius: 0,
          tiers: [0, 0, 0],
        });
      }
      places.set(place, at);
    }
    site[n] = at;
    sites[at]!.nodes.push(n);
  });

  for (const s of sites) {
    s.nodes.sort((a, b) => tier[a]! - tier[b]! || (nodes[a]!.id < nodes[b]!.id ? -1 : 1));
    const slots = towerSlots(s.nodes.length);
    const [px, py, pz] = s.position;
    const [tx, ty, tz] = s.tangent;
    const bx = py * tz - pz * ty;
    const by = pz * tx - px * tz;
    const bz = px * ty - py * tx;
    let ring = 0;
    let layer = 0;
    const perLayer = new Uint8Array(slots[slots.length - 1]!.layer + 1);
    for (const slot of slots) perLayer[slot.layer]!++;
    s.nodes.forEach((n, k) => {
      const slot = slots[k]!;
      peers[n] = perLayer[slot.layer]!;
      const x = (slot.q + slot.r / 2) * COLUMN_PITCH;
      const y = slot.r * (Math.sqrt(3) / 2) * COLUMN_PITCH;
      const h = 1 + GROUND + slot.layer * LAYER_PITCH;
      const p: Vec3 = [px * h + tx * x + bx * y, py * h + ty * x + by * y, pz * h + tz * x + bz * y];
      position.set(p, n * 3);
      const l = Math.hypot(p[0], p[1], p[2]);
      turn[n] = bearing([p[0] / l, p[1] / l, p[2] / l], s.tangent);
      s.tiers[tier[n]! as 0 | 1 | 2]++;
      ring = Math.max(ring, slot.ring);
      layer = Math.max(layer, slot.layer);
    });
    s.height = layer * LAYER_PITCH;
    s.radius = (ring + 0.5) * COLUMN_PITCH;
  }
  return { count, ids: nodes.map((node) => node.id), tier, position, turn, peers, site, sites, index };
}

const clampLat = (lat: number) => Math.min(90, Math.max(-90, lat));
