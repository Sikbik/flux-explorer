import { describe, expect, it } from "vitest";
import { SourceError } from "@/data/contract";
import { type Payment, sourceOf } from "./testkit";
import { ask, CROWD, isBusy, type Route, type Step, testimonyOf, type Wanted, walk } from "./walk";

const seen = (height: number) => ({ height, time: height });
const signal = () => new AbortController().signal;

/** Asks these lists of addresses, one hop after the other unless they say which. */
const routeOf = (...rounds: (string[] | Wanted)[]): Route => {
  let round = 0;
  const wanted = (): Wanted => {
    const next = rounds[round++] ?? [];
    return Array.isArray(next) ? { hop: round, addresses: next, ways: ["destinations"] } : next;
  };
  return { from: "A", around: 36, graphs: new Set(), wanted };
};
const all = async (steps: AsyncIterable<Step>): Promise<Step[]> => {
  const list: Step[] = [];
  for await (const step of steps) list.push(step);
  return list;
};
const line = (step: Step) => {
  if (step.type === "hop") return `hop ${step.hop} of ${step.of}`;
  const about = step.type === "graph" ? step.way : step.type === "sums" ? step.testimony.address : step.address;
  return `${step.type} ${about}`;
};

const payments: Payment[] = ["B", "C", "D"].map((to) => ["A", to, 1]);

describe("walk", () => {
  it("finishes a hop before it begins the next", async () => {
    const source = sourceOf(payments, { adds: true });
    const steps = await all(walk(source, routeOf(["A"], ["B", "C"], ["D"]), signal()));
    expect(steps.map(line)).toEqual(["hop 1 of 1", "sums A", "hop 2 of 2", "sums B", "sums C", "hop 3 of 1", "sums D"]);
  });

  it("asks only a few at a time, and hands on every answer as it comes", async () => {
    const gates = new Map<string, () => void>();
    const wait = (address: string) => new Promise<void>((resolve) => gates.set(address, resolve));
    const names = Array.from({ length: 10 }, (_, i) => `n${i}`);
    const source = sourceOf(
      names.map((name) => ["A", name, 1]),
      { adds: true, wait },
    );
    const steps = walk(source, routeOf(names), signal());
    await steps.next();
    const answer = steps.next();
    await Promise.resolve();
    expect(source.asked).toHaveLength(6);
    gates.get("n4")!();
    expect(line((await answer).value as Step)).toBe("sums n4");
    const second = steps.next();
    expect(source.asked).toHaveLength(7);
    gates.get("n0")!();
    expect(line((await second).value as Step)).toBe("sums n0");
    expect(source.busiest).toBe(6);
    await steps.return(undefined);
  });

  it("goes on when somebody does not answer, and gives up when nobody does", async () => {
    const source = sourceOf(payments, { adds: true, down: new Set(["C"]) });
    expect((await all(walk(source, routeOf(["B", "C", "D"]), signal()))).map(line)).toEqual([
      "hop 1 of 3",
      "sums B",
      "failed C",
      "sums D",
    ]);
    const names = Array.from({ length: 40 }, (_, i) => `n${i}`);
    const dead = sourceOf([], { adds: true, down: new Set(names) });
    const steps = await all(walk(dead, routeOf(names, names), signal()));
    expect(steps.filter((step) => step.type === "failed")).toHaveLength(6);
  });

  it("ends when it is cancelled, whatever is still under way", async () => {
    const abort = new AbortController();
    const source = sourceOf(payments, { adds: true, wait: () => new Promise(() => {}) });
    // Like fetch, the request itself ends with the signal.
    const { addressCounterparties } = source;
    source.addressCounterparties = (address, query, until) =>
      Promise.race([
        addressCounterparties(address, query, until),
        new Promise<never>((_, reject) => until!.addEventListener("abort", () => reject(until!.reason))),
      ]);
    const steps = walk(source, routeOf(["A", "B"]), abort.signal);
    await steps.next();
    const answer = steps.next();
    abort.abort();
    await expect(answer).rejects.toThrow();
    expect((await steps.next()).done).toBe(true);
  });

  it("reads histories where the source does not add up counterparties", async () => {
    const source = sourceOf(payments);
    const steps = await all(walk(source, routeOf(["A"]), signal()));
    expect(steps[1]).toMatchObject({ type: "history", address: "A" });
    expect(source.asked).toEqual(["history A"]);
  });
});

describe("walk with a source that makes graphs", () => {
  const five = ["b", "c", "d", "e", "f"];
  const network: Payment[] = five.map((to) => ["A", to, 1]);

  it("asks for one per hop and direction, and only those alone who are missing in it", async () => {
    const source = sourceOf([...network, ["b", "g", 1]], { adds: true, graphs: true });
    const route = routeOf(
      { hop: 1, addresses: five, ways: ["sources", "destinations"] },
      { hop: 1, addresses: ["f"], ways: ["destinations"] },
      { hop: 2, addresses: five, ways: ["destinations"] },
      { hop: 3, addresses: ["g"], ways: ["destinations"] },
    );
    const steps = await all(walk(source, route, signal()));
    expect(steps.map(line)).toEqual([
      "hop 1 of 5",
      "graph sources",
      "graph destinations",
      "hop 1 of 1",
      "sums f",
      "hop 2 of 5",
      "graph destinations",
      // One address alone is quicker to ask than a graph.
      "hop 3 of 1",
      "sums g",
      // Everyone is found, so what else is there between them?
      "graph both",
    ]);
    const asked = ["graph in 2", "graph out 2", "sums f", "graph out 3", "sums g", "graph both 3"];
    expect(source.asked).toEqual(asked);
    // Going on later, only what is new is asked.
    const further = { ...routeOf({ hop: 3, addresses: five, ways: ["destinations"] }), graphs: route.graphs };
    await all(walk(source, further, signal()));
    expect(source.asked).toEqual([...asked, "graph out 4", "graph both 4"]);
  });

  it("has everyone bring along fewer the further it goes, and never more than a source allows", async () => {
    const asked: unknown[] = [];
    const source = sourceOf(network, { adds: true, graphs: true });
    const { addressGraph } = source;
    source.addressGraph = (address, query, until) => {
      asked.push([address, query]);
      return addressGraph(address, query, until);
    };
    await all(walk(source, routeOf(five, five, five), signal()));
    expect(asked).toEqual([
      ["A", { hops: 2, fanout: 50, direction: "out" }],
      ["A", { hops: 3, fanout: 20, direction: "out" }],
      ["A", { hops: 4, fanout: 13, direction: "out" }],
      ["A", { hops: 4, fanout: 13, direction: "both" }],
    ]);
  });

  it("asks everybody alone when a graph fails, and does not ask for that graph again", async () => {
    const source = sourceOf(network, { adds: true, graphs: true, down: new Set(["A"]) });
    const route = routeOf(five, { hop: 1, addresses: five, ways: ["destinations"] });
    const steps = await all(walk(source, route, signal()));
    expect(steps.map(line)).toEqual(["hop 1 of 5", "hop 1 of 5", ...five.map((name) => `sums ${name}`)]);
    const later = routeOf(five);
    await all(walk(source, { ...later, graphs: route.graphs }, signal()));
    expect(source.asked.filter((question) => question.startsWith("graph"))).toHaveLength(1);
  });

  it("ends when it is cancelled before the graph is there", async () => {
    const abort = new AbortController();
    let open = () => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const source = sourceOf(network, { adds: true, graphs: true, wait: () => gate });
    const route = routeOf(five, five);
    const steps = walk(source, route, abort.signal);
    await steps.next();
    const answer = steps.next();
    abort.abort();
    // This source answers all the same.
    open();
    await expect(answer).rejects.toThrow();
    expect(source.asked).toEqual(["graph out 2"]);
    // Nobody got to see the graph, so the next walk has to ask for it again.
    expect(route.graphs.size).toBe(0);
  });
});

describe("ask", () => {
  it("falls back to the history when the source turns out not to know sums", async () => {
    const source = sourceOf(payments, { adds: true });
    source.addressCounterparties = async () => {
      throw new SourceError("unsupported", "no index");
    };
    expect(await ask(source, "A", signal())).toMatchObject({ type: "history", address: "A" });
  });

  it("takes an address nobody has used for one that deals with nobody", async () => {
    const step = await ask(sourceOf([], { adds: true }), "new", signal());
    expect(step).toEqual({ type: "sums", testimony: { address: "new", counterparties: 0, edges: [], next: null } });
  });
});

describe("testimonyOf", () => {
  const item = (address: string, received: string, sent: string) => ({
    address,
    received,
    sent,
    txCount: 4,
    firstSeen: seen(1),
    lastSeen: seen(9),
  });

  it("makes an edge for each direction and counts the transactions once", () => {
    const { edges, ...rest } = testimonyOf("A", {
      txs: 8,
      complete: true,
      total: 3,
      items: [item("B", "10", "30"), item("C", "5", "0"), item("A", "1", "1")],
    });
    expect(rest).toEqual({ address: "A", counterparties: 3, newest: undefined, next: null });
    expect(edges.map((e) => `${e.from}>${e.to} ${e.value} in ${e.txCount}`)).toEqual([
      "B>A 10 in 0",
      "A>B 30 in 4",
      "C>A 5 in 4",
    ]);
  });

  it("knows a crowd when it sees one", () => {
    expect(isBusy(CROWD)).toBe(false);
    expect(isBusy(CROWD + 1)).toBe(true);
    // Half of that in the newest transactions alone says the same.
    expect(isBusy(120)).toBe(false);
    expect(isBusy(120, 1000)).toBe(true);
    // Sixty transactions with forty different addresses do too, five with four do not.
    expect(isBusy(40, 60)).toBe(true);
    expect(isBusy(4, 5)).toBe(false);
  });
});
