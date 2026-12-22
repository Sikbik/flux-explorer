// Builds public/data/land.bin, the globe's land: node scripts/build-land.mjs
//
// Source: Natural Earth 1:50m land (public domain) through the world-atlas package. The output is
// deterministic, so rebuilding from the same package version gives the same bytes.
//
// The file is one gzip stream (the engine unpacks it with DecompressionStream). Little endian:
//
//   0   4   "FXL1"
//   4   u16 lattice frequency f
//   6   u16 shore map width w
//   8   u16 shore map height h
//   10  u16 shore map range in hundredths of a degree
//   12  u32 number of land cells n
//   16      one bit per lattice cell, in the order of forEachCell: is it land
//           n half bytes: steps to the nearest sea cell, 1 at the coast, at most 15
//           w * h bytes: signed distance to the shore on an equirectangular grid (0 far at sea,
//           128 the shore, 255 far inland), first row at the north pole, each byte stored as its
//           difference from the average of the left and upper neighbours
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { geoEquirectangular, geoPath } from "d3-geo";
import { feature } from "topojson-client";
import { cellCount, forEachCell, latticePoint } from "../src/globe/lattice.ts";

const FREQUENCY = 192;
const SHORE_W = 1024;
const SHORE_H = 512;
const SHORE_RANGE = 6; // degrees either side of the shore
const RASTER = 20; // raster cells per degree
const RW = 360 * RASTER;
const RH = 180 * RASTER;

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const topology = JSON.parse(readFileSync(here("../node_modules/world-atlas/land-50m.json"), "utf8"));
const land = feature(topology, topology.objects.land);

const raster = rasterize(land);
const shore = shoreMap(raster);
const { bits, depth, count } = sampleLattice(raster);

const header = Buffer.alloc(16);
header.write("FXL1", 0, "latin1");
header.writeUInt16LE(FREQUENCY, 4);
header.writeUInt16LE(SHORE_W, 6);
header.writeUInt16LE(SHORE_H, 8);
header.writeUInt16LE(SHORE_RANGE * 100, 10);
header.writeUInt32LE(count, 12);
const raw = Buffer.concat([header, bits, depth, predict(shore)]);
const packed = gzipSync(raw, { level: 9 });
packed[9] = 255; // the operating system byte, so every platform writes the same file

mkdirSync(here("../public/data"), { recursive: true });
writeFileSync(here("../public/data/land.bin"), packed);
console.log(
  `land.bin: ${count} land cells of ${cellCount(FREQUENCY)}, ${(raw.length / 1024).toFixed(0)} KB raw, ${(packed.length / 1024).toFixed(1)} KB packed`,
);

/** Land as a byte raster. d3-geo cuts the polygons at the antimeridian and closes them at the poles. */
function rasterize(geometry) {
  const rings = [];
  let ring = null;
  const projection = geoEquirectangular()
    .scale(RW / (2 * Math.PI))
    .translate([RW / 2, RH / 2])
    .precision(0.05);
  geoPath(projection, {
    moveTo: (x, y) => {
      ring = [[x, y]];
      rings.push(ring);
    },
    lineTo: (x, y) => ring.push([x, y]),
    closePath: () => {},
    arc: () => {},
  })(geometry);

  const crossings = Array.from({ length: RH }, () => []);
  for (const points of rings) {
    for (let n = 0; n < points.length; n++) {
      const [x0, y0] = points[n];
      const [x1, y1] = points[(n + 1) % points.length];
      if (y0 === y1) continue;
      const from = Math.max(0, Math.ceil(Math.min(y0, y1) - 0.5));
      const to = Math.min(RH - 1, Math.ceil(Math.max(y0, y1) - 0.5) - 1);
      for (let row = from; row <= to; row++) {
        crossings[row].push(x0 + ((row + 0.5 - y0) / (y1 - y0)) * (x1 - x0));
      }
    }
  }
  const out = new Uint8Array(RW * RH);
  for (let row = 0; row < RH; row++) {
    const xs = crossings[row].sort((a, b) => a - b);
    for (let n = 0; n + 1 < xs.length; n += 2) {
      const from = Math.max(0, Math.ceil(xs[n] - 0.5));
      const to = Math.min(RW, Math.ceil(xs[n + 1] - 0.5));
      out.fill(1, row * RW + from, row * RW + to);
    }
  }
  return out;
}

/** Signed distance to the shore: every raster cell learns its nearest shore cell in two sweeps. */
function shoreMap(cells) {
  const step = RASTER / 5; // a fifth of a degree is plenty for distances
  const w = RW / step;
  const h = RH / step;
  const isLand = (x, y) => cells[Math.floor((y + 0.5) * step) * RW + Math.floor((((x + w) % w) + 0.5) * step)] === 1;
  const px = new Float32Array(w * h);
  const py = new Float32Array(w * h);
  const pz = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const lat = Math.PI / 2 - ((y + 0.5) / h) * Math.PI;
    for (let x = 0; x < w; x++) {
      const lon = ((x + 0.5) / w) * 2 * Math.PI - Math.PI;
      px[y * w + x] = Math.cos(lat) * Math.sin(lon);
      py[y * w + x] = Math.sin(lat);
      pz[y * w + x] = Math.cos(lat) * Math.cos(lon);
    }
  }
  const nearest = new Int32Array(w * h).fill(-1);
  const chord = new Float32Array(w * h).fill(9);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const here = isLand(x, y);
      if (here !== isLand(x + 1, y) || here !== isLand(x - 1, y)) seed(x, y);
      else if ((y > 0 && here !== isLand(x, y - 1)) || (y + 1 < h && here !== isLand(x, y + 1))) seed(x, y);
    }
  }
  function seed(x, y) {
    nearest[y * w + x] = y * w + x;
    chord[y * w + x] = 0;
  }
  const relax = (at, x, y) => {
    if (y < 0 || y >= h) return;
    const s = nearest[y * w + ((x + w) % w)];
    if (s < 0) return;
    const d = Math.hypot(px[at] - px[s], py[at] - py[s], pz[at] - pz[s]);
    if (d < chord[at]) {
      chord[at] = d;
      nearest[at] = s;
    }
  };
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++)
        for (const [dx, dy] of [
          [-1, 0],
          [-1, -1],
          [0, -1],
          [1, -1],
        ])
          relax(y * w + x, x + dx, y + dy);
      for (let x = w - 1; x >= 0; x--) relax(y * w + x, x + 1, y);
    }
    for (let y = h - 1; y >= 0; y--) {
      for (let x = w - 1; x >= 0; x--)
        for (const [dx, dy] of [
          [1, 0],
          [1, 1],
          [0, 1],
          [-1, 1],
        ])
          relax(y * w + x, x + dx, y + dy);
      for (let x = 0; x < w; x++) relax(y * w + x, x - 1, y);
    }
  }
  const half = 180 / h / 2; // the shore runs between two cells, not through one
  const signed = new Float32Array(w * h);
  for (let n = 0; n < signed.length; n++) {
    const degrees = (2 * Math.asin(Math.min(1, chord[n] / 2)) * 180) / Math.PI + half;
    signed[n] = isLand(n % w, Math.floor(n / w)) ? degrees : -degrees;
  }
  const out = new Uint8Array(SHORE_W * SHORE_H);
  for (let y = 0; y < SHORE_H; y++) {
    for (let x = 0; x < SHORE_W; x++) {
      const u = ((x + 0.5) / SHORE_W) * w - 0.5;
      const v = Math.min(h - 1, Math.max(0, ((y + 0.5) / SHORE_H) * h - 0.5));
      const x0 = Math.floor(u);
      const y0 = Math.floor(v);
      const at = (cx, cy) => signed[Math.min(h - 1, cy) * w + ((cx + w) % w)];
      const top = at(x0, y0) * (1 - (u - x0)) + at(x0 + 1, y0) * (u - x0);
      const bottom = at(x0, y0 + 1) * (1 - (u - x0)) + at(x0 + 1, y0 + 1) * (u - x0);
      const d = top * (1 - (v - y0)) + bottom * (v - y0);
      out[y * SHORE_W + x] = Math.min(255, Math.max(0, Math.round(128 + (d / SHORE_RANGE) * 127)));
    }
  }
  return out;
}

/** A cell is land when most of its hexagon is. Its depth is the number of steps to the sea. */
function sampleLattice(cells) {
  const total = cellCount(FREQUENCY);
  const isLand = new Uint8Array(total);
  const position = new Float32Array(total * 3);
  const p = [0, 0, 0];
  forEachCell(FREQUENCY, (index, face, i, j) => {
    latticePoint(face, i, j, FREQUENCY, p);
    position.set(p, index * 3);
    isLand[index] = coverage(cells, p) >= 0.5 ? 1 : 0;
  });

  // Neighbours by place: a spatial hash with cells a little wider than the lattice pitch.
  const size = 0.0085;
  const bucket = (x, y, z) => `${Math.floor(x / size)},${Math.floor(y / size)},${Math.floor(z / size)}`;
  const buckets = new Map();
  for (let n = 0; n < total; n++) {
    const key = bucket(position[n * 3], position[n * 3 + 1], position[n * 3 + 2]);
    const list = buckets.get(key);
    if (list) list.push(n);
    else buckets.set(key, [n]);
  }
  const neighbours = (n) => {
    const [x, y, z] = position.subarray(n * 3, n * 3 + 3);
    const found = [];
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++)
          for (const m of buckets.get(bucket(x + dx * size, y + dy * size, z + dz * size)) ?? []) {
            const d = Math.hypot(position[m * 3] - x, position[m * 3 + 1] - y, position[m * 3 + 2] - z);
            if (m !== n && d < 0.0082) found.push(m);
          }
    return found;
  };
  const depth = new Uint8Array(total);
  let front = [];
  for (let n = 0; n < total; n++) if (isLand[n] && neighbours(n).some((m) => !isLand[m])) front.push(n);
  for (const n of front) depth[n] = 1;
  for (let d = 2; d <= 15 && front.length > 0; d++) {
    const next = [];
    for (const n of front) {
      for (const m of neighbours(n)) {
        if (!isLand[m] || depth[m] > 0) continue;
        depth[m] = d;
        next.push(m);
      }
    }
    front = next;
  }

  const bits = Buffer.alloc(Math.ceil(total / 8));
  const depths = [];
  for (let n = 0; n < total; n++) {
    if (!isLand[n]) continue;
    bits[n >> 3] |= 1 << (n & 7);
    depths.push(depth[n] || 15);
  }
  const nibbles = Buffer.alloc(Math.ceil(depths.length / 2));
  depths.forEach((d, n) => {
    nibbles[n >> 1] |= d << ((n & 1) * 4);
  });
  return { bits, depth: nibbles, count: depths.length };
}

/** Share of a cell that is land, from the centre and two rings of samples. */
function coverage(cells, p) {
  const lat = Math.asin(p[1]);
  const lon = Math.atan2(p[0], p[2]);
  const cos = Math.max(0.02, Math.cos(lat));
  let hits = 0;
  for (let n = 0; n < 19; n++) {
    const ring = n === 0 ? 0 : n < 7 ? 0.09 : 0.17;
    const turn = n < 7 ? (n * Math.PI) / 3 : (n * Math.PI) / 6;
    const y = 90 - (lat * 180) / Math.PI - ring * Math.sin(turn);
    const x = 180 + (lon * 180) / Math.PI + (ring * Math.cos(turn)) / cos;
    const row = Math.min(RH - 1, Math.max(0, Math.floor(y * RASTER)));
    hits += cells[row * RW + ((Math.floor(x * RASTER) + RW) % RW)];
  }
  return hits / 19;
}

function predict(map) {
  const out = Buffer.alloc(map.length);
  for (let y = 0; y < SHORE_H; y++) {
    for (let x = 0; x < SHORE_W; x++) {
      const left = x > 0 ? map[y * SHORE_W + x - 1] : 128;
      const up = y > 0 ? map[(y - 1) * SHORE_W + x] : left;
      out[y * SHORE_W + x] = map[y * SHORE_W + x] - ((left + up) >> 1);
    }
  }
  return out;
}
