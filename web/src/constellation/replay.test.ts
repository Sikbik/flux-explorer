import { describe, expect, it } from "vitest";
import type { Palette } from "./palette";
import { Replay } from "./replay";
import { Comets, Scene } from "./scene";
import { Session } from "./session";
import { type Payment, sourceOf, zats } from "./testkit";

const palette = new Proxy({}, { get: () => [1, 1, 1] }) as Palette;

const DAY = 86_400;
/** A's own payments are read one by one. What b paid e is known as a sum, from day 200 to 800. */
const PAYMENTS: Payment[] = [
  ["A", "b", 10, 100 * DAY],
  ["A", "b", 30, 1000 * DAY],
  ["b", "e", 2, 200 * DAY],
  ["b", "e", 3, 500 * DAY],
  ["b", "e", 5, 800 * DAY],
];

const start = async (graphs = false) => {
  const source = sourceOf(PAYMENTS, { adds: true, graphs });
  const session = new Session({ source, focus: "A", axis: "x", trace: { hops: 2, way: "both" } });
  await session.open("A");
  await session.arrived;
  await session.byMonth();
  const scene = new Scene(palette);
  scene.apply(session.getSnapshot());
  const landed: string[] = [];
  const replay = new Replay(scene, session.getSnapshot(), ({ from, to }, flux) =>
    landed.push(`${from.id}>${to.id} ${flux}`),
  );
  const flowOf = (from: string, to: string) =>
    [...scene.flows.values()].find((flow) => flow.from.id === from && flow.to.id === to)!;
  return { session, scene, replay, landed, flowOf };
};

describe("Replay", () => {
  it("starts from nothing and ends with everything, each amount once", async () => {
    const { replay, session } = await start();
    expect(replay.status()).toMatchObject({ transfers: 0, value: 0n, time: 100 * DAY });
    replay.seek(1);
    const { totals } = session.getSnapshot().whole;
    expect(replay.status()).toMatchObject({
      transfers: totals.transfers,
      value: totals.value,
      time: 1000 * DAY,
    });
    expect(totals).toMatchObject({ transfers: 5, value: zats(50) });
  });

  it("forms a tie that is only known as a sum on its first day, and counts it once all of it has moved", async () => {
    const { replay, flowOf } = await start();
    replay.seek(replay.progressAt(500 * DAY));
    expect(replay.status()).toMatchObject({ transfers: 1, value: zats(10) });
    const { goal } = flowOf("b", "e");
    const thin = goal.width;
    expect(goal.alpha).toBeGreaterThan(0);
    replay.seek(replay.progressAt(800 * DAY));
    expect(replay.status()).toMatchObject({ transfers: 4, value: zats(20) });
    expect(goal.width).toBeGreaterThan(thin);
  });

  const play = ({ scene, replay }: Awaited<ReturnType<typeof start>>) => {
    const comets = new Comets();
    let most = 0;
    for (let t = 0; t < 40 && !replay.done; t += 1 / 60) {
      scene.update(1 / 60);
      replay.update(1 / 60, 1, comets, false);
      most = Math.max(most, comets.count);
    }
    expect(replay.done).toBe(true);
    expect(most).toBeGreaterThan(0);
  };

  it("sends no comets for sums over years, since nobody knows when the money moved", async () => {
    const map = await start();
    play(map);
    expect(map.landed).toEqual(["A>b 10", "A>b 30"]);
  });

  it("sends one for each month where the months are known", async () => {
    const map = await start(true);
    const { totals } = map.session.getSnapshot().whole;
    map.replay.seek(1);
    expect(map.replay.status()).toMatchObject({ transfers: 5, value: totals.value });
    map.replay.seek(0);
    play(map);
    expect(map.landed).toEqual(["A>b 10", "b>e 2", "b>e 3", "b>e 5", "A>b 30"]);
  });
});
