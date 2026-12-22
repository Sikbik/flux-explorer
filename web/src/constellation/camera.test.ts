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

  it("offers other views of a box, none of which lets it out of the free part", () => {
    const c = camera();
    c.insets = { top: 20, right: 300, bottom: 100, left: 0 };
    const box = { minX: -500, minY: -100, maxX: 500, maxY: 100 };
    const views = [...c.viewsOf(box)];
    expect(views[0]).toEqual(c.viewOf(box));
    expect(new Set(views.map(({ x, y, zoom }) => `${x} ${y} ${zoom}`)).size).toBeGreaterThan(12);
    for (const view of views) {
      Object.assign(c, view);
      const [first, last] = [c.toScreen({ x: box.minX, y: box.minY }), c.toScreen({ x: box.maxX, y: box.maxY })];
      expect(first.x).toBeGreaterThan(-0.01);
      expect(first.y).toBeGreaterThan(19.99);
      expect(last.x).toBeLessThan(700.01);
      expect(last.y).toBeLessThan(500.01);
    }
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

  it("steps back for what is larger than the view, with a margin around it", () => {
    const c = camera();
    c.insets = { top: 0, right: 200, bottom: 0, left: 0 };
    c.reveal({ minX: -900, minY: 0, maxX: 900, maxY: 0 }, { margin: 50 });
    settle(c);
    expect(c.toScreen({ x: -900, y: 0 }).x).toBeCloseTo(50);
    expect(c.toScreen({ x: 900, y: 0 }).x).toBeCloseTo(750);
  });

  it("loses nothing that was in view if that is asked for", () => {
    const c = camera();
    const corner = c.toMap({ x: 0, y: 0 });
    c.reveal({ minX: 300, minY: -50, maxX: 1400, maxY: 50 }, { keep: true });
    settle(c);
    expect(c.toScreen(corner).x).toBeCloseTo(0);
    expect(c.toScreen(corner).y).toBeGreaterThan(0);
    expect(c.toScreen({ x: 1400, y: 0 }).x).toBeCloseTo(1000);
  });

  it("finds a view even where the panels and a margin leave no room at all", () => {
    const c = camera();
    c.insets = { top: 300, right: 0, bottom: 260, left: 0 };
    c.reveal({ minX: -200, minY: -200, maxX: 200, maxY: 200 }, { margin: 48 });
    settle(c);
    expect(c.zoom).toBeCloseTo(0.2);
    expect(c.toScreen({ x: 0, y: 0 }).y).toBeCloseTo(320);
  });

  it("keeps up with a goal that moves on before it is reached", () => {
    const c = camera();
    let goal = c.viewOf({ minX: -300, minY: -100, maxX: 300, maxY: 100 });
    c.fly(goal);
    settle(c);
    const zooms: number[] = [];
    // A map that grows with every answer, eight times a second for three seconds.
    for (let size = 1; size <= 24; size++) {
      goal = c.viewOf({ minX: -300 - size * 60, minY: -100, maxX: 300 + size * 60, maxY: 100 });
      c.fly(goal, 1.25);
      for (let i = 0; i < 8; i++) {
        c.update(1 / 60);
        zooms.push(c.zoom);
      }
    }
    expect(c.zoom / goal.zoom).toBeLessThan(1.25);
    // Without stopping, jumping or turning back on the way.
    const steps = zooms.slice(1).map((zoom, i) => zoom / zooms[i]!);
    expect(Math.max(...steps)).toBeLessThan(1);
    expect(Math.min(...steps)).toBeGreaterThan(0.97);
  });

  it("does not shoot past its goal, whatever it was doing before", () => {
    const c = camera();
    c.fly({ x: 5000, y: 0, zoom: 1 }, 0.4);
    for (let i = 0; i < 6; i++) c.update(1 / 60);
    c.fly({ x: c.x + 100, y: 0, zoom: 1 }, 1);
    const goal = c.x + 100;
    for (let i = 0; i < 200; i++) {
      c.update(1 / 60);
      expect(c.x).toBeLessThanOrEqual(goal + 0.01);
    }
    expect(c.moving).toBe(false);
    expect(c.x).toBeCloseTo(goal);
  });

  it("cuts instead of flying when motion is reduced", () => {
    const c = camera();
    c.still = true;
    c.flyTo({ x: 300, y: 0 });
    expect(c.moving).toBe(false);
    expect(c.x).toBe(300);
  });
});
