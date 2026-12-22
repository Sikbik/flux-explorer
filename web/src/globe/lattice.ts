/**
 * The honeycomb every land cell and every site sits on: a geodesic lattice, the vertices of a
 * subdivided icosahedron. Its cells are hexagons of near-equal size everywhere, with no visible
 * latitude rows. A lattice like this always has twelve five-sided cells; the icosahedron is turned
 * the way Buckminster Fuller turned his Dymaxion map, which drops all twelve into the ocean, so the
 * land is an unbroken honeycomb.
 *
 * The build script (scripts/build-land.mjs) and the engine share this file: the script stores one bit
 * per cell, and the engine regenerates the same cells in the same order. Changing the enumeration
 * means rebuilding public/data/land.bin.
 */

export type Vec3 = [number, number, number];

const RAD = Math.PI / 180;

/** Unit vector for a place. North is +y, longitude 0 faces +z, 90 east faces +x. */
export function toVector(lat: number, lon: number, out: Vec3 = [0, 0, 0]): Vec3 {
  const c = Math.cos(lat * RAD);
  out[0] = c * Math.sin(lon * RAD);
  out[1] = Math.sin(lat * RAD);
  out[2] = c * Math.cos(lon * RAD);
  return out;
}

/** Fuller's icosahedron, [lon, lat] of its vertices, all of them at sea. */
const CORNERS: readonly (readonly [number, number])[] = [
  [10.536199, 64.7],
  [-5.24539, 2.300882],
  [58.157706, 10.447378],
  [122.3, 39.1],
  [-143.47849, 50.103201],
  [-67.13233, 23.717925],
  [36.52151, -50.1032],
  [112.867673, -23.717925],
  [174.75461, -2.300882],
  [-121.84229, -10.447345],
  [-57.7, -39.1],
  [-169.4638, -64.7],
];

/** Angle between neighbouring icosahedron vertices, as seen from the centre. */
const EDGE = Math.atan(2);

interface Face {
  a: Vec3;
  b: Vec3;
  c: Vec3;
  /** which of the corners and edges this face enumerates, so shared cells appear once */
  ownsA: boolean;
  ownsB: boolean;
  ownsC: boolean;
  ownsAB: boolean;
  ownsBC: boolean;
  ownsCA: boolean;
}

const FACES: readonly Face[] = buildFaces();

function buildFaces(): Face[] {
  const v = CORNERS.map(([lon, lat]) => toVector(lat, lon));
  const near = (i: number, j: number) => {
    const p = v[i]!;
    const q = v[j]!;
    return p[0] * q[0] + p[1] * q[1] + p[2] * q[2] > 0.4;
  };
  const corners = new Set<number>();
  const edges = new Set<number>();
  const claim = (set: Set<number>, key: number) => {
    if (set.has(key)) return false;
    set.add(key);
    return true;
  };
  const faces: Face[] = [];
  for (let i = 0; i < 12; i++) {
    for (let j = i + 1; j < 12; j++) {
      for (let k = j + 1; k < 12; k++) {
        if (!near(i, j) || !near(j, k) || !near(i, k)) continue;
        faces.push({
          a: v[i]!,
          b: v[j]!,
          c: v[k]!,
          ownsA: claim(corners, i),
          ownsB: claim(corners, j),
          ownsC: claim(corners, k),
          ownsAB: claim(edges, i * 12 + j),
          ownsBC: claim(edges, j * 12 + k),
          ownsCA: claim(edges, i * 12 + k),
        });
      }
    }
  }
  return faces;
}

/**
 * Position of lattice point (i, j) on a face, with i + j <= f. Weighting by sines keeps the cells
 * within 18% of each other in area; plain barycentric weights would let them vary by 91%.
 */
export function latticePoint(face: number, i: number, j: number, f: number, out: Vec3): Vec3 {
  const { a, b, c } = FACES[face]!;
  const s = EDGE / f;
  const u = Math.sin(i * s);
  const v = Math.sin(j * s);
  const w = Math.sin((f - i - j) * s);
  const x = u * a[0] + v * b[0] + w * c[0];
  const y = u * a[1] + v * b[1] + w * c[1];
  const z = u * a[2] + v * b[2] + w * c[2];
  const n = 1 / Math.hypot(x, y, z);
  out[0] = x * n;
  out[1] = y * n;
  out[2] = z * n;
  return out;
}

export const cellCount = (f: number): number => 10 * f * f + 2;

/**
 * Visits every cell once, in a fixed order. `level` nests coarser lattices in the fine one: level 0
 * is the lattice of frequency f / 4, levels 0 and 1 together that of f / 2.
 */
export function forEachCell(
  f: number,
  visit: (index: number, face: number, i: number, j: number, level: 0 | 1 | 2) => void,
): void {
  let index = 0;
  for (let t = 0; t < FACES.length; t++) {
    const face = FACES[t]!;
    for (let i = 0; i <= f; i++) {
      for (let j = 0; j <= f - i; j++) {
        const k = f - i - j;
        if (i === f ? !face.ownsA : j === f ? !face.ownsB : k === f && !face.ownsC) continue;
        if (i !== f && j !== f && k !== f) {
          if (k === 0 && !face.ownsAB) continue;
          if (i === 0 && !face.ownsBC) continue;
          if (j === 0 && !face.ownsCA) continue;
        }
        const bits = i | j | k;
        visit(index++, t, i, j, (bits & 3) === 0 ? 0 : (bits & 1) === 0 ? 1 : 2);
      }
    }
  }
}

/** Unit tangent at a cell pointing to one of its neighbours; the hexagon's flat sides face them. */
export function latticeTangent(face: number, i: number, j: number, f: number, at: Vec3, out: Vec3): Vec3 {
  // Any neighbour works: the six directions are 60 degrees apart and a hexagon repeats every 60.
  if (i < f && j > 0) latticePoint(face, i + 1, j - 1, f, out);
  else if (i > 0) latticePoint(face, i - 1, j + (i + j < f ? 1 : 0), f, out);
  else latticePoint(face, i + 1, j, f, out);
  const d = out[0] * at[0] + out[1] * at[1] + out[2] * at[2];
  const x = out[0] - at[0] * d;
  const y = out[1] - at[1] * d;
  const z = out[2] - at[2] * d;
  const n = 1 / Math.hypot(x, y, z);
  out[0] = x * n;
  out[1] = y * n;
  out[2] = z * n;
  return out;
}

export interface Cell {
  /** the same for every node that falls in this cell */
  key: number;
  position: Vec3;
  tangent: Vec3;
}

const NEIGHBOURS = [
  [1, 0],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [0, -1],
  [1, -1],
] as const;

/** The cell nearest to a direction: the exact inverse of `latticePoint`, then hexagonal rounding. */
export function nearestCell(p: Vec3, f: number): Cell {
  // The face whose planar barycentric coordinates are all positive (largest minimum wins ties).
  let best = -1;
  let bestMin = Number.NEGATIVE_INFINITY;
  let u = 0;
  let v = 0;
  let w = 0;
  for (let t = 0; t < FACES.length; t++) {
    const { a, b, c } = FACES[t]!;
    const det = triple(a, b, c);
    const x = triple(p, b, c) / det;
    const y = triple(a, p, c) / det;
    const z = triple(a, b, p) / det;
    const m = Math.min(x, y, z);
    if (m > bestMin) {
      bestMin = m;
      best = t;
      u = x;
      v = y;
      w = z;
    }
  }
  u = Math.max(u, 0);
  v = Math.max(v, 0);
  w = Math.max(w, 0);
  // Planar weights are proportional to sin(share * EDGE), with shares that sum to 1: find the scale.
  const top = Math.max(u, v, w);
  let lo = 0;
  let hi = 1 / top;
  for (let n = 0; n < 40; n++) {
    const s = (lo + hi) / 2;
    const sum = Math.asin(Math.min(1, u * s)) + Math.asin(Math.min(1, v * s)) + Math.asin(Math.min(1, w * s));
    if (sum < EDGE) lo = s;
    else hi = s;
  }
  const s = (lo + hi) / 2;
  const fi = (Math.asin(Math.min(1, u * s)) / EDGE) * f;
  const fj = (Math.asin(Math.min(1, v * s)) / EDGE) * f;
  const fk = f - fi - fj;
  let i = Math.round(fi);
  let j = Math.round(fj);
  const k = Math.round(fk);
  const di = Math.abs(i - fi);
  const dj = Math.abs(j - fj);
  const dk = Math.abs(k - fk);
  if (di > dj && di > dk) i = f - j - k;
  else if (dj > dk) j = f - i - k;
  i = Math.min(f, Math.max(0, i));
  j = Math.min(f - i, Math.max(0, j));
  // Rounding happens on the flat triangle, where distances are a little off: let the neighbours compete.
  const from: Vec3 = [0, 0, 0];
  const closeness = (a: number, b: number) => {
    if (a < 0 || b < 0 || a + b > f) return -1;
    latticePoint(best, a, b, f, from);
    return from[0] * p[0] + from[1] * p[1] + from[2] * p[2];
  };
  let nearest = closeness(i, j);
  const [i0, j0] = [i, j];
  for (const [a, b] of NEIGHBOURS) {
    const c = closeness(i0 + a, j0 + b);
    if (c <= nearest) continue;
    nearest = c;
    i = i0 + a;
    j = j0 + b;
  }
  const position = latticePoint(best, i, j, f, [0, 0, 0]);
  const tangent = latticeTangent(best, i, j, f, position, [0, 0, 0]);
  // Cells on a shared edge can be reached through either face, so the key comes from the place itself.
  const q = (x: number) => Math.round((x + 1) * 20000);
  return { key: (q(position[0]) * 40001 + q(position[1])) * 40001 + q(position[2]), position, tangent };
}

function triple(a: Vec3, b: Vec3, c: Vec3): number {
  return a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
}
