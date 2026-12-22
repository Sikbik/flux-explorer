import { describe, expect, it } from "vitest";
import { centreOf } from "./centre";

describe("centreOf", () => {
  it("has no view of nothing", () => {
    expect(centreOf([])).toBeNull();
  });

  it("looks straight at places close together, a little nearer", () => {
    const view = centreOf([
      { lat: 48, lon: 11 },
      { lat: 50, lon: 11 },
    ]);
    expect(view?.lat).toBeCloseTo(49);
    expect(view?.lon).toBeCloseTo(11);
    expect(view?.zoom).toBeGreaterThan(1.25);
    expect(view?.zoom).toBeLessThan(1.5);
  });

  it("averages directions rather than numbers, across the date line", () => {
    const view = centreOf([
      { lat: 0, lon: 170 },
      { lat: 0, lon: -170 },
    ]);
    expect(Math.abs(view?.lon ?? 0)).toBeCloseTo(180);
  });

  it("frames the whole planet for places spread around it", () => {
    const view = centreOf([
      { lat: 50, lon: 8 },
      { lat: 37, lon: -122 },
      { lat: 1, lon: 104 },
    ]);
    expect(view?.zoom).toBe(1);
  });

  it("copes with places that cancel out", () => {
    const view = centreOf([
      { lat: 0, lon: 0 },
      { lat: 0, lon: 180 },
    ]);
    expect(view).toEqual({ lat: 0, lon: 0, zoom: 1 });
  });
});
