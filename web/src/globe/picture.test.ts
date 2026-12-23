import { PerspectiveCamera, Vector3 } from "three/webgpu";
import { describe, expect, it } from "vitest";
import { CameraRig } from "./camera";
import { toVector } from "./lattice";
import { restingView } from "./picture";

const PLACES = [
  [50, 9],
  [26, 14],
  [-34, 18],
  [65, -18],
  [28, 77],
  [-12, -38],
] as const;

describe("the still picture", () => {
  it.each([
    [1440, 840, 40],
    [1920, 1000, 110],
    [390, 520, 0],
    [600, 400, 500],
  ])("shows every place where the 3D globe has it, on %i x %i with %i covered", (width, height, left) => {
    const rig = new CameraRig();
    const camera = new PerspectiveCamera();
    rig.resize(width, height, { top: 0, right: 0, bottom: 0, left });
    rig.apply(camera);
    const view = restingView(width, height, left);
    for (const [lat, lon] of PLACES) {
      for (const h of [1, 1.12]) {
        const at = toVector(lat, lon).map((v) => v * h) as [number, number, number];
        const seen = new Vector3(...at).project(camera);
        const spot = view.place(...at);
        expect(spot.x).toBeCloseTo(((seen.x + 1) / 2) * width, 1);
        expect(spot.y).toBeCloseTo(((1 - seen.y) / 2) * height, 1);
        expect(spot.hidden).toBe(false);
      }
    }
  });

  it("hides what lies behind the planet, but not what stands out over its edge", () => {
    const { place } = restingView(1440, 840, 40);
    const behind = toVector(-26, -166);
    expect(place(...behind).hidden).toBe(true);
    expect(place(behind[0] * 1.1, behind[1] * 1.1, behind[2] * 1.1).hidden).toBe(true);
    // 87 degrees from the middle, over the pole: the ground is out of sight there, and a tall tower is not.
    const past = toVector(180 - 26 - 87, 14 + 180);
    expect(place(...past).hidden).toBe(true);
    expect(place(past[0] * 1.2, past[1] * 1.2, past[2] * 1.2).hidden).toBe(false);
  });
});
