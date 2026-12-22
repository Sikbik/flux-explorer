import { describe, expect, it } from "vitest";
import { Ledger } from "./ledger";
import { bestTrail, findTrail } from "./quest";
import { graphAround, type Payment, sourceOf, tx } from "./testkit";
import { CROWD } from "./walk";

/** Everything these payments say, as one graph. */
function booksOf(...payments: Payment[]): Ledger[] {
  const ledger = new Ledger();
  const everybody = { hops: 6, fanout: 1000, direction: "both", busy: 10_000 } as const;
  ledger.chart({ way: null, graph: graphAround(payments, "A", everybody) });
  return [ledger];
}
const trailOf = (...payments: Payment[]) => bestTrail(booksOf(...payments), "A", "B")?.join(" ");
/** One that deals with so many that the money of all of them mixes. */
const crowdAt = (hub: string) => Array.from({ length: CROWD + 1 }, (_, i): Payment => [`c${i}`, hub, 1]);

describe("bestTrail", () => {
  it("is a short one, and of several as short the widest", () => {
    expect(trailOf(["A", "x", 90], ["x", "B", 5], ["A", "y", 20], ["y", "B", 30])).toBe("A y B");
    expect(trailOf(["A", "x", 90], ["x", "z", 90], ["z", "B", 90], ["A", "y", 2], ["y", "B", 3])).toBe("A y B");
    // Whichever way the money ran.
    expect(trailOf(["B", "x", 90], ["x", "A", 80], ["A", "y", 20], ["y", "B", 30])).toBe("A x B");
    expect(trailOf(["A", "x", 1], ["B", "y", 1])).toBeUndefined();
  });

  it("takes a step more for money that can have gone all the way, but not two", () => {
    const shared: Payment[] = [
      ["z", "A", 900],
      ["z", "B", 900],
    ];
    expect(trailOf(...shared, ["A", "x", 5], ["x", "y", 5], ["y", "B", 5])).toBe("A x y B");
    expect(trailOf(...shared, ["A", "x", 5], ["x", "y", 5], ["y", "w", 5], ["w", "B", 5])).toBe("A z B");
  });

  it("knows that nobody passes money on before it is there", () => {
    const fits: Payment[] = [
      ["A", "v", 5, 100],
      ["v", "w", 5, 200],
      ["w", "B", 5, 300],
    ];
    expect(trailOf(["A", "x", 50, 500], ["x", "B", 50, 400], ...fits)).toBe("A v w B");
    expect(trailOf(["A", "x", 50, 400], ["x", "B", 50, 500], ...fits)).toBe("A x B");
  });

  it("goes through a crowd when everything else is much longer, and never through what is no address", () => {
    const through: Payment[] = [...crowdAt("hub"), ["A", "hub", 9], ["hub", "B", 9]];
    expect(trailOf(...through)).toBe("A hub B");
    expect(trailOf(...through, ["A", "x", 1], ["x", "y", 1], ["y", "B", 1])).toBe("A x y B");
    const zigzag: Payment[] = [
      ["A", "x", 1],
      ["y", "x", 1],
      ["y", "z", 1],
      ["B", "z", 1],
    ];
    expect(trailOf(...through, ...zigzag)).toBe("A hub B");
    const ledger = new Ledger();
    for (const id of ["A", "B"]) ledger.add(id, { items: [tx(9, [], 5, { kind: "coinbase" })], next: null });
    expect(bestTrail([ledger], "A", "B")).toBeNull();
  });
});

describe("findTrail", () => {
  const STEPS = ["A", "s1", "s2", "s3", "s4", "s5", "B"];
  const LONG = STEPS.slice(1).map((id, i): Payment => [STEPS[i]!, id, 100 - i, 1000 + i]);
  const { signal } = new AbortController();
  const find = (source: ReturnType<typeof sourceOf>, known = new Ledger()) =>
    findTrail(source, "A", "B", known, signal);

  it("finds where the surroundings of the two meet, and only hands on what is on the way", async () => {
    const strangers: Payment[] = [
      ["A", "far", 500],
      ["s2", "far", 3],
    ];
    const source = sourceOf([...LONG, ...strangers], { graphs: true, pairs: true });
    const trail = await find(source);
    expect(trail!.steps).toEqual(STEPS);
    expect(trail!.graph.nodes.map(({ address }) => address)).toEqual(STEPS);
    expect(trail!.graph.edges.map(({ from, to }) => `${from}>${to}`).sort()).toEqual(
      LONG.map(([from, to]) => `${from}>${to}`).sort(),
    );
    expect(source.asked.sort()).toEqual(["graph A in 3", "graph A out 3", "graph B in 3", "graph B out 3", "pair A B"]);
  });

  it("sees what little the two had with each other, which is among the largest of neither", async () => {
    const others = ["A", "B"].flatMap((id) =>
      Array.from({ length: 80 }, (_, i): Payment => (i % 2 ? [id, `${id}${i}`, 50 + i] : [`${id}${i}`, id, 50 + i])),
    );
    const payments: Payment[] = [...others, ["A", "B", 2, 50], ["B", "A", 1, 60]];
    const trail = await find(sourceOf(payments, { graphs: true, pairs: true }));
    expect(trail!.steps).toEqual(["A", "B"]);
    const ledger = new Ledger();
    ledger.chart({ way: null, graph: trail!.graph });
    expect(ledger.book("A").get("B")).toMatchObject({ paid: 2, back: 1, count: 2, first: 50, last: 60 });
    expect(await find(sourceOf(payments, { graphs: true }))).toBeNull();
  });

  it("goes on from what the map knows already", async () => {
    // Too small for a graph around either, but the centre of a map was asked for a thousand of those it dealt with.
    const others = Array.from({ length: 40 }, (_, i): Payment => ["A", `a${i}`, 50 + i]);
    const payers = Array.from({ length: 10 }, (_, i): Payment => [`x${i}`, "x", 50 + i]);
    const payments: Payment[] = [...others, ...payers, ["A", "x", 1], ["x", "B", 1]];
    const source = sourceOf(payments, { graphs: true });
    expect(await find(source)).toBeNull();
    const [known] = booksOf(...payments.slice(0, -1));
    expect((await find(source, known))!.steps).toEqual(["A", "x", "B"]);
  });

  it("only gives up for lack of an answer when it found nothing without it", async () => {
    const near: Payment[] = [
      ["A", "x", 5],
      ["x", "B", 5],
    ];
    const half = sourceOf(near, { graphs: true, down: new Set(["B"]) });
    expect((await find(half))!.steps).toEqual(["A", "x", "B"]);
    await expect(find(sourceOf(LONG, { graphs: true, down: new Set(["B"]) }))).rejects.toThrow("no answer");
    // Nobody ever used B.
    expect(await find(sourceOf([["A", "x", 5]], { graphs: true, pairs: true }))).toBeNull();
  });
});
