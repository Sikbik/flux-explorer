import { describe, expect, it } from "vitest";
import { Camera } from "./camera";

function camera(): Camera {
  const c = new Camera();
  c.width = 1000;
  c.height = 600;
  return c;
}
const settle = (c: Camera) => {
  for (let i = 0; i < 600 && c.moving; i++) c.update(1 / 60);
};

describe("Camera", () => {
  it("turns map places into screen places and back", () => {
    const c = camera();
    Object.assign(c, { x: 40, y: -10, zoom: 2 });
    expect(c.toScreen({ x: 40, y: -10 })).toEqual({ x: 500, y: 300 });
    expect(c.toMap(c.toScreen({ x: 7, y: 9 }))).toEqual({ x: 7, y: 9 });
  });

  it("fits a box into the part no panel covers", () => {
    const c = camera();
    c.insets = { top: 0, right: 300, bottom: 100, left: 0 };
    c.fly(c.viewOf({ minX: -200, minY: -100, maxX: 200, maxY: 100 }));
    settle(c);
    expect(c.zoom).toBeCloseTo(1.75);
    const middle = c.toScreen({ x: 0, y: 0 });
    expect(middle.x).toBeCloseTo(350);
    expect(middle.y).toBeCloseTo(250);
  });

  it("keeps the point under the pointer while zooming", () => {
    const c = camera();
    const pointer = { x: 820, y: 110 };
    const before = c.toMap(pointer);
    c.zoomAt(pointer, 3);
    for (let i = 0; i < 20; i++) {
      c.update(1 / 60);
      expect(c.toMap(pointer).x).toBeCloseTo(before.x, 6);
      expect(c.toMap(pointer).y).toBeCloseTo(before.y, 6);
    }
    settle(c);
    expect(c.zoom).toBeCloseTo(3);
  });

  it("does not move when what matters is already in view", () => {
    const c = camera();
    c.reveal({ minX: -100, minY: -100, maxX: 100, maxY: 100 });
    expect(c.moving).toBe(false);
    c.reveal({ minX: 450, minY: -50, maxX: 600, maxY: 50 });
    settle(c);
    expect(c.toScreen({ x: 600, y: 0 }).x).toBeCloseTo(1000);
    expect(c.zoom).toBe(1);
  });

  it("cuts instead of flying when motion is reduced", () => {
    const c = camera();
    c.still = true;
    c.flyTo({ x: 300, y: 0 });
    expect(c.moving).toBe(false);
    expect(c.x).toBe(300);
  });
});
