import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { bearing, decodeLand } from "./land";
import { toVector } from "./lattice";

const file = fileURLToPath(new URL("../../public/data/land.bin", import.meta.url));
const raw = gunzipSync(readFileSync(file));
const land = decodeLand(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer);

/** Angle in degrees from a place to the nearest land cell. */
const toLand = (lat: number, lon: number) => {
  const p = toVector(lat, lon);
  let best = -1;
  for (let n = 0; n < land.cells.length; n += 4) {
    best = Math.max(best, land.cells[n]! * p[0] + land.cells[n + 1]! * p[1] + land.cells[n + 2]! * p[2]);
  }
  return (Math.acos(Math.min(1, best)) * 180) / Math.PI;
};
const shore = (lat: number, lon: number) => {
  const { data, width, height, range } = land.shore;
  const x = Math.floor(((lon + 180) / 360) * width);
  const y = Math.floor(((90 - lat) / 180) * height);
  return ((data[y * width + x]! - 128) / 127) * range;
};

describe("land data", () => {
  it("stays small", () => expect(statSync(file).size).toBeLessThan(200 * 1024));

  it("covers about as much of the planet as land does", () => {
    const [coarse, middle, all] = land.counts;
    expect(all / (10 * 192 * 192 + 2)).toBeGreaterThan(0.27);
    expect(all / (10 * 192 * 192 + 2)).toBeLessThan(0.31);
    expect(all / middle).toBeCloseTo(4, 0);
    expect(middle / coarse).toBeCloseTo(4, 0);
    expect(land.cells).toHaveLength(all * 4);
  });

  it("puts land and sea in the right places", () => {
    for (const [lat, lon] of [
      [50.1, 8.7],
      [39, -98],
      [-25, 134],
      [68, 100],
      [-80, 20],
      [66, 175],
    ] as const) {
      expect(toLand(lat, lon)).toBeLessThan(0.4);
      expect(shore(lat, lon)).toBeGreaterThan(0);
    }
    for (const [lat, lon] of [
      [30, -45],
      [0, -150],
      [-40, 80],
      [42, 51],
      [0, 179.9],
    ] as const) {
      expect(toLand(lat, lon)).toBeGreaterThan(0.4);
      expect(shore(lat, lon)).toBeLessThan(0);
    }
  });

  it("rejects anything else", () => {
    expect(() => decodeLand(new ArrayBuffer(4))).toThrow();
    expect(() => decodeLand(raw.buffer.slice(raw.byteOffset, raw.byteOffset + 900) as ArrayBuffer)).toThrow();
  });

  it("measures bearings from east towards north", () => {
    expect(bearing([0, 0, 1], [1, 0, 0])).toBeCloseTo(0, 9);
    expect(bearing([0, 0, 1], [0, 1, 0])).toBeCloseTo(Math.PI / 2, 9);
  });
});
