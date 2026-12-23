import { PerspectiveCamera, Vector3 } from "three/webgpu";
import { describe, expect, it } from "vitest";
import { CameraRig, MAX_ZOOM, turn } from "./camera";
import { toVector } from "./lattice";
import { REST_LAT } from "./view";

const rig = (width = 1600, height = 900) => {
  const r = new CameraRig();
  r.resize(width, height, { top: 0, right: 0, bottom: 0, left: 0 });
  r.apply(new PerspectiveCamera());
  return r;
};
const run = (r: CameraRig, seconds: number) => {
  for (let t = 0; t < seconds; t += 1 / 60) r.update(1 / 60);
};
/** Where a place appears, in CSS pixels. */
const at = (r: CameraRig, lat: number, lon: number, width = 1600, height = 900) => {
  const camera = new PerspectiveCamera();
  r.apply(camera);
  const v = new Vector3(...toVector(lat, lon)).project(camera);
  return { x: (v.x * 0.5 + 0.5) * width, y: (0.5 - v.y * 0.5) * height };
};

describe("camera", () => {
  it("turns the short way round", () => {
    expect(turn(170, -170)).toBe(20);
    expect(turn(-170, 170)).toBe(-20);
    expect(turn(10, 370)).toBe(0);
  });

  it("frames the whole planet at rest, in any shape of canvas", () => {
    for (const [w, h] of [
      [1600, 900],
      [390, 700],
      [480, 360],
    ] as const) {
      const r = rig(w, h);
      const camera = new PerspectiveCamera();
      r.apply(camera);
      const disc = r.pixelsPerUnit / Math.sqrt(camera.position.lengthSq() - 1);
      expect(disc / (Math.min(w, h) / 2)).toBeGreaterThan(0.7);
      expect(disc / (Math.min(w, h) / 2)).toBeLessThan(0.8);
    }
  });

  it("looks at its target in the middle of the free area", () => {
    const r = rig();
    r.lat = 20;
    r.lon = 40;
    expect(at(r, 20, 40).x).toBeCloseTo(800, 3);
    expect(at(r, 20, 40).y).toBeCloseTo(450, 3);
    r.resize(1600, 900, { top: 0, right: 0, bottom: 100, left: 600 });
    expect(at(r, 20, 40).x).toBeCloseTo(1100, 3);
    expect(at(r, 20, 40).y).toBeCloseTo(400, 3);
  });

  it("keeps the planet visible when an inset is too large for the canvas", () => {
    const r = rig(390, 520);
    r.resize(390, 520, { top: 0, right: 330, bottom: 150, left: 470 });
    const camera = new PerspectiveCamera();
    r.apply(camera);
    const disc = r.pixelsPerUnit / Math.sqrt(camera.position.lengthSq() - 1);
    expect(disc).toBeGreaterThan(60);
    const centre = at(r, r.lat, r.lon, 390, 520);
    expect(centre.x - disc).toBeGreaterThan(0);
    expect(centre.x + disc).toBeLessThan(390);
  });

  it("flies to a place and stays there", () => {
    const r = rig();
    r.flyTo(-30, 150, 5, true);
    run(r, 12);
    expect(r.lat).toBeCloseTo(-30, 5);
    expect(turn(r.lon, 150)).toBeCloseTo(0, 5);
    expect(r.zoom).toBeCloseTo(5, 5);
  });

  it("drifts at rest after a while, but not under the pointer", () => {
    const r = rig();
    r.hold();
    r.release(1);
    const from = r.lon;
    run(r, 2);
    expect(r.lon).toBeCloseTo(from, 6);
    run(r, 6);
    expect(r.lon).toBeLessThan(from - 1);
    r.attentive = true;
    run(r, 1);
    const held = r.lon;
    run(r, 2);
    expect(r.lon).toBeCloseTo(held, 6);
  });

  it("has no motion of its own when still", () => {
    const r = rig();
    r.still = true;
    const from = r.lon;
    run(r, 10);
    expect(r.lon).toBe(from);
    r.flyTo(10, 20, 3, true);
    expect([r.lat, r.lon, r.zoom]).toEqual([10, 20, 3]);
    expect(r.moving).toBe(false);
  });

  it("keeps the surface under the pointer while dragging", () => {
    const r = rig();
    r.lat = 0;
    r.lon = 0;
    const before = at(r, 0, 0);
    r.hold();
    r.drag(30, 0, 1 / 60);
    // Straight on, at the centre, the ground moves as far as the pointer does.
    expect(at(r, 0, 0).x - before.x).toBeGreaterThan(26);
    expect(at(r, 0, 0).x - before.x).toBeLessThan(34);
  });

  it("limits zoom and latitude, and comes back to rest", () => {
    const r = rig();
    r.zoomBy(1000);
    expect(r.zoom).toBe(MAX_ZOOM);
    r.rotateBy(500, 0);
    expect(r.lat).toBeLessThan(90);
    r.rest();
    run(r, 3.1);
    expect(r.zoom).toBeCloseTo(1, 5);
    expect(r.lat).toBeCloseTo(REST_LAT, 5);
  });

  it("comes closer in a small canvas, so a data centre looks the same", () => {
    expect(rig(480, 360).siteZoom).toBeGreaterThan(rig(1600, 900).siteZoom * 1.5);
  });
});
