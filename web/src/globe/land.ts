/**
 * Loads public/data/land.bin (see scripts/build-land.mjs for the format) and turns it into vertex data:
 * the land cells of the honeycomb and a map of the distance to the shore.
 */
import { cellCount, forEachCell, latticePoint, latticeTangent, type Vec3 } from "./lattice";

export interface Land {
  /** per cell: unit direction, then the bearing of the hexagon (radians from east towards north) */
  cells: Float32Array;
  /** per cell, 0..255: depth inland, lattice level (0, 127, 255), two random bytes */
  info: Uint8Array;
  /** cells of level 0, of levels 0 and 1, and all of them: the array is sorted by level */
  counts: readonly [number, number, number];
  /** angular distance between neighbouring cells, radians, for each of those three */
  pitch: readonly [number, number, number];
  shore: { data: Uint8Array<ArrayBuffer>; width: number; height: number; range: number };
}

let landFile: Promise<Land | null> | null = null;

/** The land file, loaded once per page. Without it the globe still works, as an ocean world. */
export function sharedLand(): Promise<Land | null> {
  landFile ??= loadLand(`${import.meta.env.BASE_URL}data/land.bin`).catch((error) => {
    console.warn("globe: no land data", error);
    landFile = null;
    return null;
  });
  return landFile;
}

export async function loadLand(url: string, signal?: AbortSignal): Promise<Land> {
  const response = await fetch(url, { signal: signal ?? null });
  if (!response.ok || !response.body) throw new Error(`Land data: HTTP ${response.status}`);
  const stream = response.body.pipeThrough(new DecompressionStream("gzip"));
  return decodeLand(await new Response(stream).arrayBuffer());
}

export function decodeLand(buffer: ArrayBuffer): Land {
  const view = new DataView(buffer);
  if (view.byteLength < 16 || view.getUint32(0, true) !== 0x314c5846) throw new Error("Land data: unknown format");
  const f = view.getUint16(4, true);
  const width = view.getUint16(6, true);
  const height = view.getUint16(8, true);
  const range = view.getUint16(10, true) / 100;
  const total = view.getUint32(12, true);
  const bitsAt = 16;
  const depthAt = bitsAt + Math.ceil(cellCount(f) / 8);
  const shoreAt = depthAt + Math.ceil(total / 2);
  if (view.byteLength !== shoreAt + width * height) throw new Error("Land data: truncated file");
  const bytes = new Uint8Array(buffer);

  const isLand = (index: number) => ((bytes[bitsAt + (index >> 3)]! >> (index & 7)) & 1) === 1;
  const perLevel: [number, number, number] = [0, 0, 0];
  forEachCell(f, (index, _face, _i, _j, level) => {
    if (isLand(index)) perLevel[level]++;
  });
  const next = [0, perLevel[0], perLevel[0] + perLevel[1]];

  const cells = new Float32Array(total * 4);
  const info = new Uint8Array(total * 4);
  const p: Vec3 = [0, 0, 0];
  const t: Vec3 = [0, 0, 0];
  let seen = 0;
  let seed = 0x9e3779b9;
  forEachCell(f, (index, face, i, j, level) => {
    if (!isLand(index)) return;
    const depth = (bytes[depthAt + (seen >> 1)]! >> ((seen & 1) * 4)) & 15;
    seen++;
    const at = next[level]! * 4;
    next[level]!++;
    latticePoint(face, i, j, f, p);
    latticeTangent(face, i, j, f, p, t);
    cells[at] = p[0];
    cells[at + 1] = p[1];
    cells[at + 2] = p[2];
    cells[at + 3] = bearing(p, t);
    seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x7f4a7c15;
    info[at] = Math.round(((depth - 1) / 14) * 255);
    info[at + 1] = level === 0 ? 0 : level === 1 ? 127 : 255;
    info[at + 2] = (seed >>> 8) & 255;
    info[at + 3] = (seed >>> 20) & 255;
  });

  const shore = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * width + x;
      const left = x > 0 ? shore[at - 1]! : 128;
      const up = y > 0 ? shore[at - width]! : left;
      shore[at] = bytes[shoreAt + at]! + ((left + up) >> 1);
    }
  }

  const step = Math.sqrt((8 * Math.PI) / (Math.sqrt(3) * cellCount(f)));
  return {
    cells,
    info,
    counts: [perLevel[0], perLevel[0] + perLevel[1], total],
    pitch: [step * 4, step * 2, step],
    shore: { data: shore, width, height, range },
  };
}

/** Angle of a tangent `t` at `p`, from east towards north. */
export function bearing(p: Vec3, t: Vec3): number {
  const n = Math.hypot(p[0], p[2]) || 1;
  const ex = p[2] / n;
  const ez = -p[0] / n;
  const east = t[0] * ex + t[2] * ez;
  // north = p x east
  const north = t[0] * (p[1] * ez) + t[1] * (p[2] * ex - p[0] * ez) + t[2] * (-p[1] * ex);
  return Math.atan2(north, east);
}
