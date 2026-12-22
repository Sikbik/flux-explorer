import { describe, expect, it } from "vitest";
import type { ChainSource } from "@/data/contract";
import { fleetsOf } from "./look";
import type { Palette } from "./palette";
import { Scene } from "./scene";
import { Session } from "./session";

const palette = new Proxy({}, { get: () => [1, 1, 1] }) as Palette;

/** A pays b, c and d. */
const source = {
  id: "demo",
  addressTxs: async (address: string) => ({
    items: (address === "A" ? ["b", "c", "d"] : []).map((other, i) => ({
      txid: other,
      height: i,
      time: 100 - i,
      kind: "transfer",
      delta: "-100000000",
      counterparties: [other],
    })),
    next: null,
  }),
} as unknown as ChainSource;

const start = async () => {
  const session = new Session({ source, focus: "A", axis: "x" });
  await session.open("A");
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

describe("Scene", () => {
  it("lets new stars bloom out of the star they belong to, and then rests", async () => {
    const { session, scene } = await start();
    const places = session.getSnapshot().places;
    expect(scene.stars.get("b")).toMatchObject({ presence: 0, ...places.get("A") });
    run(scene, 4);
    const b = scene.stars.get("b")!;
    expect([b.x, b.y]).toEqual([places.get("b")!.x, places.get("b")!.y]);
    expect(b.presence).toBeCloseTo(1, 1);
    expect(scene.settled).toBe(true);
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
    run(scene, 3);
    const { x, y } = scene.stars.get("c")!;
    expect({ x, y }).toEqual({ ...session.getSnapshot().places.get("c") });
  });

  it("fades what a filter hides, and lets go of stars that left the map", async () => {
    const { session, scene } = await start();
    session.setFilter({ window: { from: 100, to: 100 } });
    scene.apply(session.getSnapshot());
    expect(["b", "c", "d"].map((id) => scene.stars.get(id)!.quiet)).toEqual([false, true, true]);
    await session.open("b");
    session.close("b");
    session.recentre("A");
    session.reset();
    scene.apply(session.getSnapshot());
    run(scene, 4);
    expect([...scene.stars.keys()].sort()).toEqual(["A", "b", "c", "d"]);
  });
});
