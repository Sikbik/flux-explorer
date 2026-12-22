import { describe, expect, it } from "vitest";
import { type Arrival, Arrivals } from "./arrivals";
import { Comets, type FlowActor } from "./scene";

const flow = (row: number, index = row) =>
  ({ index, row, bend: 0, from: { x: 0, y: 0 }, to: { x: 100, y: 0 } }) as unknown as FlowActor;
const arrival = (row: number, share: number): Arrival => ({ flow: flow(row), value: BigInt(row), share });

describe("Arrivals", () => {
  it("fly one after another, the largest first, each with its amount, until they land", () => {
    const [arrivals, comets, landed] = [new Arrivals(), new Comets(), [] as number[]];
    const run = (seconds: number) => {
      for (let t = 0; t < seconds; t += 1 / 60) {
        arrivals.update(1 / 60, 1, comets, (one) => landed.push(one.flow.row));
      }
    };
    arrivals.launch([arrival(1, 0.1), arrival(2, 0.9)]);
    run(0.2);
    expect(arrivals.announcements.map(({ value }) => value)).toEqual([2n]);
    expect(comets.count).toBeGreaterThan(0);
    run(0.4);
    expect(arrivals.announcements.map(({ value }) => value)).toEqual([2n, 1n]);
    // Those of the next block wait until these are on their way.
    arrivals.launch([arrival(3, 1)]);
    run(3.4);
    expect(landed).toEqual([2, 1, 3]);
    expect([arrivals.any, comets.count, arrivals.announcements.length]).toEqual([false, 0, 0]);
  });

  it("are only some of very many, and none on a flow that has left the map", () => {
    const [arrivals, comets, landed] = [new Arrivals(), new Comets(), [] as number[]];
    arrivals.launch(Array.from({ length: 300 }, (_, i) => arrival(i, i / 300)));
    for (let t = 0; t < 12; t += 1 / 30) arrivals.update(1 / 30, 1, comets, (one) => landed.push(one.flow.row));
    expect(landed).toHaveLength(12);
    expect(landed[0]).toBe(299);
    arrivals.launch([{ flow: flow(1, -1), value: 1n, share: 1 }]);
    arrivals.update(1 / 60, 1, comets, () => landed.push(-1));
    expect(arrivals.any).toBe(false);
    expect(landed).toHaveLength(12);
  });
});
