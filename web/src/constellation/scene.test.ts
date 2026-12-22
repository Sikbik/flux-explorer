import { describe, expect, it } from "vitest";
import { fleetsOf } from "./look";
import type { Palette } from "./palette";
import { Scene } from "./scene";
import { Session } from "./session";
import { type Payment, sourceOf } from "./testkit";

/** Colours that can be told apart. */
const palette = new Proxy({}, { get: (_, name) => (name === "received" ? [0, 0, 1] : [1, 0, 0]) }) as Palette;

const PAYMENTS: Payment[] = [
  ["A", "b", 1, 100],
  ["A", "c", 1, 99],
  ["A", "d", 1, 98],
  ["b", "e", 1, 101],
  ["c", "b", 1, 102],
];

const start = async (hops = 1) => {
  const source = sourceOf(PAYMENTS, { adds: true });
  const session = new Session({ source, focus: "A", axis: "x", trace: { hops, way: "both" } });
  await session.open("A");
  await session.arrived;
  const scene = new Scene(palette);
  let moons = 0;
  scene.onRows = (_, count) => {
    moons = count;
  };
  scene.apply(session.getSnapshot());
  return { session, scene, moons: () => moons };
};
const run = (scene: Scene, seconds: number) => {
  for (let t = 0; t < seconds; t += 1 / 60) scene.update(1 / 60);
};
const flowOf = (scene: Scene, from: string, to: string) =>
  [...scene.flows.values()].find((flow) => flow.from.id === from && flow.to.id === to)!;

describe("Scene", () => {
  it("lets new stars bloom out of the star they belong to, and then rests", async () => {
    const { session, scene } = await start();
    const { places } = session.getSnapshot().layout;
    expect(scene.stars.get("b")).toMatchObject({ presence: 0, ...places.get("A") });
    run(scene, 4);
    const b = scene.stars.get("b")!;
    expect([b.x, b.y]).toEqual([places.get("b")!.x, places.get("b")!.y]);
    expect(b.presence).toBeCloseTo(1, 1);
    expect(scene.settled).toBe(true);
    // At rest there is nothing to write down, and nothing new to send on.
    const { version } = scene;
    run(scene, 0.5);
    expect(scene.version).toBe(version);
  });

  it("unfolds hop by hop when several arrive at once, each star out of the one before it", async () => {
    const { session, scene } = await start(2);
    const [b, e] = ["b", "e"].map((id) => scene.stars.get(id)!);
    run(scene, 0.25);
    // The first is on its way, and the second still waits where it is.
    expect(b!.presence).toBeGreaterThan(0.1);
    expect(e!.presence).toBe(0);
    expect(Math.hypot(b!.x, b!.y)).toBeGreaterThan(20);
    expect(Math.hypot(b!.x - e!.x, b!.y - e!.y)).toBeLessThan(20);
    run(scene, 4);
    const { x, y } = session.getSnapshot().layout.places.get("e")!;
    expect([e!.x, e!.y, e!.origin]).toEqual([x, y, null]);
  });

  it("gives an operator its moons when the node registry arrives after the map", async () => {
    const { session, scene, moons } = await start();
    expect(moons()).toBe(0);
    session.setFleets(
      fleetsOf([
        { address: "c", tier: "cumulus" },
        { address: "c", tier: "stratus" },
        { address: null, tier: "nimbus" },
      ]),
    );
    scene.apply(session.getSnapshot());
    expect(moons()).toBe(2);
    expect(scene.stars.get("c")!.fleet).toEqual({ cumulus: 1, nimbus: 0, stratus: 1 });
    run(scene, 4);
    const { x, y } = scene.stars.get("c")!;
    expect({ x, y }).toEqual({ ...session.getSnapshot().layout.places.get("c") });
  });

  it("fades what a filter hides, and lets go of stars that left the map", async () => {
    const { session, scene } = await start();
    session.setFilter({ window: { from: 100, to: 100 } });
    scene.apply(session.getSnapshot());
    expect(["b", "c", "d"].map((id) => scene.stars.get(id)!.quiet)).toEqual([false, true, true]);
    await session.open("b");
    session.close("b");
    session.reset();
    scene.apply(session.getSnapshot());
    run(scene, 4);
    expect([...scene.stars.keys()].sort()).toEqual(["A", "b", "c", "d"]);
  });

  it("lights the trail of a star and who it deals with, and dims the rest", async () => {
    const { session, scene } = await start(2);
    session.select({ type: "star", id: "e" });
    scene.apply(session.getSnapshot());
    const light = Object.fromEntries([...scene.stars].map(([id, { goal }]) => [id, [goal.emphasis, goal.dim]]));
    expect(light).toEqual({ A: [0.4, 0], b: [0.4, 0], c: [0, 1], d: [0, 1], e: [1, 0] });
    expect(flowOf(scene, "A", "b").goal.emphasis).toBeGreaterThan(1);
    expect(flowOf(scene, "A", "c").goal.hush).toBeLessThan(0.5);
  });

  it("gives the whole trail of a chosen star its point of view: what came towards it was received", async () => {
    const { session, scene } = await start(2);
    const colour = (from: string, to: string) => (flowOf(scene, from, to).goal.blue === 1 ? "received" : "sent");
    expect([colour("A", "b"), colour("b", "e")]).toEqual(["sent", "sent"]);
    session.select({ type: "star", id: "e" });
    scene.apply(session.getSnapshot());
    expect([colour("A", "b"), colour("b", "e"), colour("A", "c")]).toEqual(["received", "received", "sent"]);
  });

  it("rules an orbit for every hop, and puts them in view", async () => {
    const { session, scene } = await start(2);
    run(scene, 3);
    expect(scene.orbits.map(({ hop, half }) => [hop, half])).toEqual([
      [1, 1],
      [2, 1],
    ]);
    const [stars, everything] = [scene.bounds()!, scene.bounds(() => true, true)!];
    expect(everything.minY).toBeLessThanOrEqual(stars.minY);
    session.setTrace({ hops: 1 });
    scene.apply(session.getSnapshot());
    run(scene, 3);
    expect(scene.orbits.map(({ hop }) => hop)).toEqual([1]);
  });
});
