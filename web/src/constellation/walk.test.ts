import { describe, expect, it, vi } from "vitest";
import { SourceError } from "@/data/contract";
import { type Payment, sourceOf } from "./testkit";
import { ask, CROWD, isBusy, isWalked, type Route, type Start, type Step, testimonyOf, walk } from "./walk";

const seen = (height: number) => ({ height, time: height });
const signal = () => new AbortController().signal;

/** Wants these addresses to be asked, one hop after the other. */
const routeOf = (...rounds: string[][]): Route => {
  let round = 0;
  return {
    charted: new Set(),
    needs: () => ({ starts: [], wanted: { hop: ++round, addresses: rounds[round - 1] ?? [] } }),
  };
};
const all = async (steps: AsyncIterable<Step>): Promise<Step[]> => {
  const list: Step[] = [];
  for await (const step of steps) list.push(step);
  return list;
};
const line = (step: Step) => {
  if (step.type === "hop") return `hop ${step.hop} of ${step.of}`;
  if (step.type === "graphs") return `graphs ${step.graphs.map(({ way }) => way ?? "across").join(", ")}`;
  return `${step.type} ${step.type === "sums" ? step.testimony.address : step.address}`;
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

describe("walk with a source that answers for many at once", () => {
  const together = (asked: string[][]) => {
    const source = sourceOf(payments, { adds: true });
    return {
      ...source,
      counterpartiesOfMany: async (addresses: readonly string[], query: { limit?: number }, until?: AbortSignal) => {
        asked.push([...addresses]);
        const each = async (address: string) => ({
          address,
          ...(await source.addressCounterparties(address, query, until)),
        });
        return Promise.all(addresses.map(each));
      },
    };
  };

  it("asks for a whole hop in one question", async () => {
    const asked: string[][] = [];
    const steps = await all(walk(together(asked), routeOf(["A"], ["B", "C"]), signal()));
    expect(steps.map(line)).toEqual(["hop 1 of 1", "sums A", "hop 2 of 2", "sums B", "sums C"]);
    expect(asked).toEqual([["A"], ["B", "C"]]);
  });

  it("asks each alone when the question for all of them fails", async () => {
    const source = {
      ...sourceOf(payments, { adds: true }),
      counterpartiesOfMany: () => Promise.reject(new SourceError("notFound", "No such endpoint.")),
    };
    const steps = await all(walk(source, routeOf(["B", "C"]), signal()));
    expect(steps.map(line)).toEqual(["hop 1 of 2", "sums B", "sums C"]);
  });
});

describe("walk with a source that makes graphs", () => {
  const network: Payment[] = [
    ["x", "A", 5],
    ["A", "y", 3],
    ["y", "z", 2],
  ];
  const centre: Start = {
    address: "A",
    ways: ["sources", "destinations"],
    whole: true,
    fanout: [36, 8, 4],
    monthly: false,
  };
  /** A map with these starts, on which these are missing once it has its graphs. */
  const mapOf = (starts: Start[], missing: string[] = [], charted = new Set<string>()): Route => {
    let left = missing;
    return {
      charted,
      needs: () => {
        const addresses = charted.size > 0 ? left : [];
        if (charted.size > 0) left = [];
        return { starts, wanted: { hop: 1, addresses } };
      },
    };
  };
  /** What a source is asked for when it makes graphs. */
  const listen = (source: ReturnType<typeof sourceOf>) => {
    const queries: unknown[] = [];
    const { addressGraph } = source;
    source.addressGraph = (address, query, until) => {
      queries.push([address, query]);
      return addressGraph(address, query, until);
    };
    return queries;
  };

  it("asks for all hops at once, and only those alone who are missing then", async () => {
    const source = sourceOf(network, { adds: true, graphs: true });
    const steps = await all(walk(source, mapOf([centre], ["z"]), signal()));
    expect(steps.map(line)).toEqual(["graphs sources, destinations, across", "hop 1 of 1", "sums z"]);
    expect(source.asked).toEqual(["graph A in 3", "graph A out 3", "graph A both 2", "sums z"]);
    expect(source.busiest).toBe(3);
  });

  it("has everyone bring along some more than the map shows, but never those the map calls busy", async () => {
    const source = sourceOf(network, { adds: true, graphs: true });
    const queries = listen(source);
    await all(walk(source, mapOf([{ ...centre, fanout: [120, 8, 4, 3] }]), signal()));
    expect(queries).toEqual([
      ["A", { hops: 4, fanout: [100, 18, 9, 6], direction: "in", busy: CROWD, months: false }],
      ["A", { hops: 4, fanout: [100, 18, 9, 6], direction: "out", busy: CROWD, months: false }],
      // Only for the ties between the two sides, so the strongest will do.
      ["A", { hops: 2, fanout: [120, 8], direction: "both", busy: CROWD, months: false }],
    ]);
  });

  it("makes no graph again, nor one that a longer one contains", async () => {
    const source = sourceOf(network, { adds: true, graphs: true });
    const { charted } = mapOf([]);
    await all(walk(source, mapOf([centre], [], charted), signal()));
    source.asked.length = 0;
    for (const starts of [[centre], [{ ...centre, fanout: [36] }], [{ ...centre, ways: ["sources"], whole: false }]]) {
      expect(isWalked(source, mapOf(starts as Start[], [], charted))).toBe(true);
    }
    const further = mapOf([{ ...centre, fanout: [36, 8, 4, 3] }], [], charted);
    expect(isWalked(source, further)).toBe(false);
    await all(walk(source, further, signal()));
    expect(source.asked).toEqual(["graph A in 4", "graph A out 4"]);
    // One that knows the months is a new one, but then it does for both.
    source.asked.length = 0;
    const monthly = { ...centre, monthly: true };
    await all(walk(source, mapOf([monthly], [], charted), signal()));
    expect(source.asked).toEqual(["graph A in 3 by month", "graph A out 3 by month", "graph A both 2 by month"]);
    expect(isWalked(source, mapOf([centre], [], new Set([...charted].filter((name) => name.includes("month")))))).toBe(
      true,
    );
    // Whoever was opened by hand has some of their own.
    source.asked.length = 0;
    const opened: Start = { address: "y", ways: ["destinations"], whole: true, fanout: [16, 4], monthly: false };
    await all(walk(source, mapOf([centre, opened], [], charted), signal()));
    expect(source.asked).toEqual(["graph y out 2", "graph y both 2"]);
  });

  it("does without a graph that fails, and does not ask for it again", async () => {
    const source = sourceOf(network, { adds: true, graphs: true, down: new Set(["A"]) });
    const route = mapOf([centre], ["x", "y"]);
    const steps = await all(walk(source, route, signal()));
    expect(steps.map(line)).toEqual(["hop 1 of 2", "sums x", "sums y"]);
    expect(isWalked(source, route)).toBe(true);
  });

  it("ends when it is cancelled before all graphs are there", async () => {
    const abort = new AbortController();
    let open = () => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const source = sourceOf(network, { adds: true, graphs: true });
    const { addressGraph } = source;
    source.addressGraph = async (address, query, until) => {
      if (query.direction === "out") await gate;
      return addressGraph(address, query, until);
    };
    const route = mapOf([centre]);
    const answer = walk(source, route, abort.signal).next();
    await vi.waitFor(() => expect(source.asked).toEqual(["graph A in 3", "graph A both 2"]));
    abort.abort();
    // This source answers all the same.
    open();
    await expect(answer).rejects.toThrow();
    // Nobody got to see the graphs, so the next walk has to ask for all of them again.
    expect(route.charted.size).toBe(0);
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
    expect(isBusy(300)).toBe(false);
    expect(isBusy(300, 1000)).toBe(true);
    // Sixty transactions with forty different addresses do too, five with four do not.
    expect(isBusy(40, 60)).toBe(true);
    expect(isBusy(4, 5)).toBe(false);
  });
});
