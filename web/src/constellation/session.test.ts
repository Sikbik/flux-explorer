import { describe, expect, it, vi } from "vitest";
import { DEV_FUND_ADDRESS } from "@/chain/protocol";
import { type AddressTx, type ChainSource, SourceError } from "@/data/contract";
import { PROTOCOL } from "./ledger";
import { footprint } from "./look";
import { type Room, Session, type SessionOptions, UNFOLD_STEP } from "./session";
import { dealingWith, foldId, legsOf } from "./structure";
import { type Payment, sourceOf, tx, zats } from "./testkit";

/** A small made-up network: A pays forty addresses, one of which (p0) goes on to pay others. */
const PAYMENTS: Payment[] = [
  ...Array.from({ length: 40 }, (_, i): Payment => ["A", `p${i}`, 400 - i * 10, 5000 - i * 50]),
  [DEV_FUND_ADDRESS, "A", 1, 10],
  ...Array.from({ length: 6 }, (_, i): Payment => ["p0", `q${i}`, 10, 6000 + i]),
  ["p0", "p39", 5, 6100],
  ["q0", "r0", 4, 7000],
];
const ROOM: Room = { fanout: [20, 8, 4, 3], opened: 8, asks: 50, stars: 500 };
const fold = foldId("A", "out");

const start = async (options: Partial<SessionOptions> = {}) => {
  const session = new Session({
    source: sourceOf(PAYMENTS, { rewards: { A: 1 } }),
    focus: "A",
    axis: "x",
    room: ROOM,
    ...options,
  });
  await session.open(session.centre);
  await session.arrived;
  return session;
};
const ids = (session: Session) => session.getSnapshot().structure.stars.map((star) => star.id);
const starOf = (session: Session, id: string) => {
  const { stars, indexOf } = session.getSnapshot().structure;
  return stars[indexOf.get(id) ?? -1];
};

describe("Session", () => {
  it("opens the centre, folds the small ones and keeps landmarks out of the fold", async () => {
    const session = await start();
    const { structure, layout, expansions, walk } = session.getSnapshot();
    expect(ids(session)).toContain(DEV_FUND_ADDRESS);
    expect(starOf(session, fold)!.members).toHaveLength(21);
    expect(layout.places.size).toBe(structure.stars.length);
    expect(expansions.get("A")).toMatchObject({ state: "ready", coverage: { read: 41, complete: true } });
    expect(walk).toMatchObject({ state: "resting", full: false });
  });

  it("letters the addresses that dealt most with the centre", async () => {
    const { letters } = (await start()).getSnapshot();
    expect([letters.get("p0"), letters.get("p1"), letters.get("p2")]).toEqual(["α", "β", "γ"]);
    expect(letters.size).toBeLessThanOrEqual(24);
    expect(letters.has("A")).toBe(false);
  });

  it("shows around an opened star whom it deals with, one hop further out", async () => {
    const session = await start();
    const { y } = session.getSnapshot().layout.places.get("p1")!;
    await session.open("p0");
    const { structure, layout } = session.getSnapshot();
    expect(starOf(session, "q5")).toMatchObject({ hop: 2, home: "p0", side: 1 });
    // It turns out p0 also paid p39, which was folded. It comes out where it is closest to the centre.
    expect(starOf(session, "p39")).toMatchObject({ hop: 1, home: "A" });
    // Whoever was there stays about where it was.
    expect(Math.abs(layout.places.get("p1")!.y - y)).toBeLessThan(60);
    // The payment both sides know about is counted once.
    expect(structure.transfers.filter((t) => t.from === "A" && t.to === "p0")).toHaveLength(1);
  });

  it("closes a star again", async () => {
    const session = await start();
    const count = ids(session).length;
    await session.open("p0");
    session.close("p0");
    expect(ids(session)).not.toContain("q0");
    expect(ids(session)).toHaveLength(count + 1); // p39 has been seen, so it stays out
  });

  it("brings addresses out of a fold, largest first", async () => {
    const session = await start();
    const inside = starOf(session, fold)!.members;
    session.select({ type: "star", id: fold });
    session.unfold(fold);
    expect(ids(session)).toEqual(expect.arrayContaining(inside.slice(0, UNFOLD_STEP)));
    expect(ids(session)).not.toContain(inside[UNFOLD_STEP]);
    expect(session.getSnapshot().selection).toBeNull();
    session.pull("p39");
    expect(ids(session)).toContain("p39");
  });

  it("adds the protocol as a source when block rewards are shown", async () => {
    const session = await start();
    expect(ids(session)).not.toContain(PROTOCOL);
    session.setRewards(true);
    expect(ids(session)).toContain(PROTOCOL);
    expect(session.getSnapshot().whole.totals.transfers).toBe(42);
    session.setRewards(false);
    expect(ids(session)).not.toContain(PROTOCOL);
  });

  it.each([false, true])("shows block rewards by itself when there is nothing else (sums: %s)", async (adds) => {
    const source = sourceOf([], { rewards: { fund: 3 }, adds });
    for (const history of [undefined, null]) {
      const session = await start({ source, focus: "fund", history });
      expect(ids(session)).toEqual(["fund", PROTOCOL]);
      session.reset();
      expect(ids(session)).toEqual(["fund", PROTOCOL]);
    }
  });

  it("makes room for FluxNodes it hears about later", async () => {
    const session = await start();
    const before = session.getSnapshot();
    const fleet = { cumulus: 12, nimbus: 5, stratus: 2 };
    session.setFleets(new Map([["p7", fleet]]));
    const after = session.getSnapshot();
    expect(after.structure).toBe(before.structure);
    expect(after.weights).toBe(before.weights);
    const operator = after.layout.places.get("p7")!;
    for (const [id, p] of after.layout.places) {
      if (id !== "p7") expect(Math.hypot(p.x - operator.x, p.y - operator.y)).toBeGreaterThan(footprint(5, fleet));
    }
    // The registry is read again every few minutes. The same news moves nothing.
    session.setFleets(new Map([["p7", { ...fleet, cumulus: 13 }]]));
    expect(session.getSnapshot().layout).toBe(after.layout);
  });

  it("filters without touching the structure", async () => {
    const session = await start();
    const { structure } = session.getSnapshot();
    session.setFilter({ min: zats(300) });
    session.setFilter({ window: { from: 4900, to: 5000 } });
    const after = session.getSnapshot();
    expect(after.structure).toBe(structure);
    expect(after.weights.totals.transfers).toBe(3);
    expect(after.whole.totals.transfers).toBe(41);
  });

  it("changes the centre, and the orbits form around it where it is", async () => {
    const session = await start();
    const { x, y } = session.getSnapshot().layout.places.get("p0")!;
    session.recentre("p0");
    await new Promise((resolve) => setTimeout(resolve));
    const { focus, structure, layout } = session.getSnapshot();
    expect(focus).toBe("p0");
    expect(structure.stars[0]!.id).toBe("p0");
    expect(starOf(session, "A")).toMatchObject({ hop: 1, side: -1 });
    expect(starOf(session, "q0")).toMatchObject({ hop: 1, side: 1 });
    expect(layout.places.get("p0")).toEqual({ x, y });
  });

  it("starts over", async () => {
    const session = await start();
    const fresh = ids(session);
    await session.open("p0");
    session.setFilter({ min: 1n });
    session.setRewards(true);
    session.setTrace({ way: "sources" });
    session.reset();
    expect(ids(session)).toEqual(fresh);
    expect(session.getSnapshot()).toMatchObject({
      rewards: false,
      filter: { window: null, min: 0n },
      trace: { hops: 1, way: "both" },
    });
  });

  it("shows an unused address as an empty map and a broken source as an error", async () => {
    const empty = await start({ focus: "nobody" });
    expect(empty.getSnapshot().expansions.get("nobody")).toMatchObject({ state: "ready", coverage: { read: 0 } });
    expect(ids(empty)).toEqual(["nobody"]);
    const broken = await start({ source: sourceOf(PAYMENTS, { down: new Set(["A"]) }) });
    expect(broken.getSnapshot().expansions.get("A")).toMatchObject({ state: "error", coverage: null });
  });

  it("keeps what it read before a failure, and goes on from there", async () => {
    let fails = true;
    const pages: Record<string, { items: AddressTx[]; next: string | null }> = {
      start: { items: [tx(-5, ["x"], 20)], next: "more" },
      more: { items: [tx(-5, ["y"], 10)], next: null },
    };
    const source = {
      id: "demo",
      addressTxs: async (_: string, { cursor }: { cursor: string | null }) => {
        if (cursor === "more" && fails) throw new SourceError("unavailable", "no answer");
        return pages[cursor ?? "start"];
      },
    } as unknown as ChainSource;
    const session = await start({ source });
    expect(session.getSnapshot().expansions.get("A")).toMatchObject({ state: "error", coverage: { read: 1 } });
    expect(ids(session)).toEqual(["A", "x"]);
    fails = false;
    await session.retry("A");
    expect(session.getSnapshot().expansions.get("A")).toMatchObject({ state: "ready", coverage: { read: 2 } });
    expect(ids(session).sort()).toEqual(["A", "x", "y"]);
  });
});

describe("a session that walks", () => {
  const walking = (hops: number, options: Partial<SessionOptions> = {}) =>
    start({ source: sourceOf(PAYMENTS, { adds: true }), trace: { hops, way: "both" }, ...options });

  it("goes as many hops as it should, and reads the transactions of the centre only", async () => {
    const source = sourceOf(PAYMENTS, { adds: true });
    const session = await walking(3, { source });
    expect(starOf(session, "q3")).toMatchObject({ hop: 2, home: "p0" });
    expect(starOf(session, "r0")).toMatchObject({ hop: 3, home: "q0" });
    expect(session.getSnapshot().walk).toMatchObject({ state: "resting", failed: 0 });
    expect(new Set(source.asked.filter((question) => question.startsWith("history")))).toEqual(new Set(["history A"]));
    // Nobody was asked twice.
    const sums = source.asked.filter((question) => question.startsWith("sums"));
    expect(new Set(sums).size).toBe(sums.length);
  });

  it("only asks for what is new when it goes further, and nothing when it goes back", async () => {
    const source = sourceOf(PAYMENTS, { adds: true });
    const session = await walking(1, { source });
    expect(ids(session)).not.toContain("q0");
    const before = source.asked.length;
    session.setTrace({ hops: 2 });
    await session.arrived;
    expect(ids(session)).toContain("q0");
    expect(source.asked.length).toBe(before + 21);
    session.setTrace({ hops: 1 });
    session.setTrace({ hops: 2 });
    await session.arrived;
    expect(ids(session)).toContain("q0");
    expect(source.asked.length).toBe(before + 21);
  });

  it("follows one direction alone", async () => {
    const session = await walking(2, { trace: { hops: 2, way: "sources" } });
    expect(ids(session)).toEqual(["A", DEV_FUND_ADDRESS]);
    session.setTrace({ way: "destinations" });
    await session.arrived;
    expect(ids(session)).not.toContain(DEV_FUND_ADDRESS);
    expect(ids(session)).toContain("q0");
  });

  it("stops when told to, keeps what it found, and goes on later", async () => {
    let open = () => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const source = sourceOf(PAYMENTS, { adds: true, wait: (address) => (address === "A" ? Promise.resolve() : gate) });
    const session = new Session({ source, focus: "A", axis: "x", room: ROOM, trace: { hops: 2, way: "both" } });
    await session.open("A");
    expect(session.getSnapshot().walk).toMatchObject({ state: "walking", hop: 2, done: 0, of: 20 });
    session.stop();
    expect(session.getSnapshot().walk.state).toBe("stopped");
    expect(ids(session)).toContain("p0");
    const asked = source.asked.length;
    open();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(source.asked.length).toBe(asked);
    session.resume();
    await session.arrived;
    expect(session.getSnapshot().walk.state).toBe("resting");
    expect(ids(session)).toContain("q0");
  });

  it("never says it is on an earlier hop again, whoever turns up late further inside", async () => {
    // The centre pays x next to nothing. That x matters is only known once d, two hops out, has answered.
    const payments: Payment[] = [
      ["A", "b", 100, 1],
      ["A", "c", 90, 1],
      ...["w", "x", "y", "z"].map((name): Payment => ["A", name, 1, 1]),
      ["b", "d", 50, 2],
      ["d", "x", 40, 3],
      ["x", "e", 30, 4],
    ];
    const source = sourceOf(payments, { adds: true });
    const room: Room = { fanout: [2, 2, 2, 2], opened: 4, asks: 9, stars: 50 };
    const session = new Session({ source, focus: "A", axis: "x", room, trace: { hops: 3, way: "both" } });
    const steps: string[] = [];
    session.subscribe(() => {
      const { state, hop, done, of } = session.getSnapshot().walk;
      if (state === "walking" && done < of) steps.push(`hop ${hop}, ${done} of ${of}`);
    });
    await session.open("A");
    await session.arrived;
    expect(source.asked.filter((question) => question.startsWith("sums"))).toEqual(
      ["A", "b", "c", "d", "x", "e"].map((name) => `sums ${name}`),
    );
    expect(starOf(session, "x")).toMatchObject({ hop: 1, home: "A" });
    expect([...new Set(steps)]).toEqual(["hop 2, 0 of 2", "hop 3, 0 of 1", "hop 3, 1 of 2", "hop 3, 2 of 3"]);
  });

  it("makes the same map from a few graphs as from asking everybody", async () => {
    const source = sourceOf(PAYMENTS, { adds: true, graphs: true });
    const [alone, session] = [await walking(3), await walking(3, { source })];
    expect(new Set(ids(session))).toEqual(new Set(ids(alone)));
    expect(session.getSnapshot().whole.totals).toEqual(alone.getSnapshot().whole.totals);
    expect(session.getSnapshot().walk).toMatchObject({ state: "resting", reached: 3, failed: 0 });
    expect(source.asked.filter((question) => !question.startsWith("history"))).toEqual([
      "graph A both 1 by month",
      "sums A",
      "graph A in 3",
      "graph A out 3",
      "graph A both 2",
    ]);
    // It is known of everyone, even at the last hop, with how many others they deal and what they hold.
    expect(starOf(session, "r0")).toMatchObject({ hop: 3, circle: { total: 1 }, balance: zats(4) });
  });

  it("does not wait for the centre before it asks for graphs", async () => {
    let open = () => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const source = sourceOf(PAYMENTS, { adds: true, graphs: true });
    const { addressCounterparties } = source;
    source.addressCounterparties = async (...query) => {
      await gate;
      return addressCounterparties(...query);
    };
    const session = new Session({ source, focus: "A", axis: "x", room: ROOM, trace: { hops: 3, way: "both" } });
    const opening = session.open("A");
    expect(session.getSnapshot().walk).toMatchObject({ state: "walking", reached: 1, hop: 0 });
    await session.arrived;
    expect(ids(session)).toEqual(expect.arrayContaining(["p0", "q0", "r0"]));
    expect(session.getSnapshot().expansions.get("A")).toMatchObject({ state: "loading" });
    const { circle } = starOf(session, "A")!;
    expect(circle!.total).toBe(41);
    open();
    await opening;
    expect(starOf(session, "A")!.circle).toMatchObject({ total: 41, named: 41 });
  });

  it("asks everybody alone when no graph can be made", async () => {
    const source = sourceOf(PAYMENTS, { adds: true, graphs: true });
    source.addressGraph = async () => {
      throw new SourceError("unavailable", "no answer");
    };
    const session = await walking(3, { source });
    expect(starOf(session, "r0")).toMatchObject({ hop: 3, home: "q0" });
    expect(session.getSnapshot().walk).toMatchObject({ state: "resting", reached: 3, failed: 0 });
  });

  it("asks again for graphs that were still under way when somebody changed their mind", async () => {
    let slow: Promise<void> | null = null;
    const source = sourceOf(PAYMENTS, { adds: true, graphs: true, wait: () => slow ?? Promise.resolve() });
    const session = await walking(1, { source });
    slow = new Promise(() => {});
    session.setTrace({ hops: 2 });
    await vi.waitFor(() => expect(source.asked).toContain("graph A out 2"));
    session.setTrace({ hops: 1 });
    slow = null;
    session.setTrace({ hops: 2 });
    await session.arrived;
    expect(ids(session)).toContain("q0");
    expect(source.asked.filter((question) => question === "graph A out 2")).toHaveLength(2);
    // And not everyone they would have been about: p39 is at the end of them, but on the map it is closer.
    expect(source.asked.filter((question) => question.startsWith("sums"))).toEqual(["sums A", "sums p39"]);
    expect(session.getSnapshot().walk).toMatchObject({ state: "resting", failed: 0 });
  });

  it("asks somebody itself once they are opened, and for a graph around them", async () => {
    const source = sourceOf(PAYMENTS, { adds: true, graphs: true });
    const session = await walking(3, { source });
    const before = source.asked.length;
    const opening = session.open("p0");
    // What the graphs around the centre said about it shows at once.
    expect(starOf(session, "p0")).toMatchObject({ hub: true, followed: true });
    expect(ids(session)).toContain("q5");
    await opening;
    await session.arrived;
    expect(source.asked.slice(before).sort()).toEqual(
      ["graph p0 both 1 by month", "graph p0 both 2", "graph p0 out 2", "history p0", "history p0", "sums p0"].sort(),
    );
    // At the last hop the money is not followed any further, so there is nothing to ask for one way.
    await session.open("r0");
    await session.arrived;
    expect(source.asked.filter((question) => question.startsWith("graph r0"))).toEqual([
      "graph r0 both 1 by month",
      "graph r0 both 1",
    ]);
  });

  it("asks whoever is looked at for the ties that no graph has, once", async () => {
    // The payer s also paid r0. The graph of payers does not go there, and the one of payees has never seen s.
    const payments: Payment[] = [...PAYMENTS, ["s", "A", 3, 50], ["s", "r0", 1, 7500]];
    const source = sourceOf(payments, { adds: true, graphs: true });
    const session = await walking(3, { source });
    const tied = () => {
      const { stars, flows } = session.getSnapshot().structure;
      return flows.some(({ from, to }) => stars[from]!.id === "s" && stars[to]!.id === "r0");
    };
    expect(ids(session)).toEqual(expect.arrayContaining(["s", "r0"]));
    expect(tied()).toBe(false);
    const before = source.asked.length;
    // Somebody travelling along the stars with the arrow keys looks at none of these.
    for (const id of ["p3", "p4", "r0"]) session.select({ type: "star", id });
    await vi.waitFor(() => expect(tied()).toBe(true), { timeout: 2000 });
    expect(source.asked.slice(before)).toEqual(["graph r0 both 1 by month"]);
    session.select(null);
    session.select({ type: "star", id: "r0" });
    await new Promise((resolve) => setTimeout(resolve, 220));
    expect(source.asked).toHaveLength(before + 1);
  });

  it("finds out in which months everything moved once somebody looks at a stretch of time", async () => {
    const DAY = 86_400;
    // What p0 paid q0 in the first half of the year and in the second is one sum, until somebody wants to know.
    const payments: Payment[] = [
      ["A", "p0", 100, 10 * DAY],
      ["p0", "q0", 7, 40 * DAY],
      ["p0", "q0", 9, 300 * DAY],
    ];
    const source = sourceOf(payments, { adds: true, graphs: true });
    const session = await walking(2, { source });
    const between = () => {
      const { structure, weights } = session.getSnapshot();
      return dealingWith(structure, weights, "p0", "q0");
    };
    expect(between()).toMatchObject({ sent: zats(16), open: false });
    const before = source.asked.length;
    session.setFilter({ window: { from: 0, to: 100 * DAY } });
    expect(between()).toMatchObject({ sent: 0n, open: true });
    await session.byMonth();
    expect(between()).toMatchObject({ sent: zats(7), open: false });
    expect(source.asked.slice(before)).toEqual(
      ["in 2", "out 2", "both 2"].map((question) => `graph A ${question} by month`),
    );
    // From now on everything new is asked that way at once.
    session.setTrace({ hops: 3 });
    session.setFilter({ window: { from: 0, to: 50 * DAY } });
    await session.arrived;
    expect(source.asked.slice(before + 3)).toEqual(["graph A in 3 by month", "graph A out 3 by month"]);
  });

  it("names more counterparties than fit into one answer", async () => {
    const many = Array.from({ length: 230 }, (_, i): Payment => ["A", `n${i}`, 1000 - i, 100]);
    const source = sourceOf(many, { adds: true });
    const session = await walking(1, { source, history: { enough: 1, atMost: 1 } });
    expect(source.asked.filter((question) => question.startsWith("sums"))).toEqual([
      "sums A",
      "sums A from 100",
      "sums A from 200",
    ]);
    expect(starOf(session, "A")).toMatchObject({ circle: { total: 230, named: 230 }, more: 0 });
    expect(session.getSnapshot().whole.totals).toMatchObject({ relationships: 230, transfers: 230 });
  });

  it("goes on with the list of somebody the walk only asked for the largest", async () => {
    const many = Array.from({ length: 130 }, (_, i): Payment => ["p0", `n${i}`, 1000 - i, 6000]);
    const source = sourceOf([["A", "p0", 5, 5000], ...many], { adds: true });
    const session = await walking(2, { source });
    expect(starOf(session, "p0")).toMatchObject({ circle: { total: 131, named: 41 } });
    await session.open("p0");
    expect(starOf(session, "p0")).toMatchObject({ circle: { total: 131, named: 131 }, more: 0 });
    expect(source.asked.filter((question) => question.startsWith("sums p0"))).toEqual(["sums p0", "sums p0 from 40"]);
  });

  it("counts those who do not answer, and asks them again on request", async () => {
    const down = new Set(["p0", "p3"]);
    const session = await walking(2, { source: sourceOf(PAYMENTS, { adds: true, down }) });
    expect(session.getSnapshot().walk).toMatchObject({ state: "resting", failed: 2 });
    expect(ids(session)).not.toContain("q0");
    down.clear();
    session.resume();
    await session.arrived;
    expect(session.getSnapshot().walk).toMatchObject({ state: "resting", failed: 0 });
    expect(ids(session)).toContain("q0");
  });

  it("makes far fewer maps than it gets answers", async () => {
    const source = sourceOf(PAYMENTS, { adds: true, wait: () => new Promise((resolve) => setTimeout(resolve, 2)) });
    const session = new Session({ source, focus: "A", axis: "x", room: ROOM, trace: { hops: 3, way: "both" } });
    let maps = 0;
    session.subscribe(() => maps++);
    await session.open("A");
    await session.arrived;
    expect(source.asked.length).toBeGreaterThan(25);
    expect(maps).toBeLessThan(15);
  });

  it("makes a small map from a single question when it should not read transactions", async () => {
    const source = sourceOf(PAYMENTS, { adds: true });
    const session = await walking(1, { source, history: null });
    expect(source.asked).toEqual(["sums A"]);
    expect(session.getSnapshot()).toMatchObject({
      expansions: new Map([["A", { state: "ready", error: null, coverage: null }]]),
      whole: { totals: { relationships: 41, transfers: 41 } },
    });
    expect(session.getSnapshot().structure.transfers).toEqual([]);
  });

  it("gives the same sums whether it adds up histories or asks for them", async () => {
    const [told, read] = [await walking(1, { history: null }), await start()];
    expect(told.getSnapshot().whole.totals).toEqual(read.getSnapshot().whole.totals);
    expect(new Set(ids(told))).toEqual(new Set(ids(read)));
  });
});

describe("a session that looks for somebody", () => {
  /** A paid s1, who paid s2, and so on until B. Two others only ever dealt with each other. */
  const STEPS = ["A", "s1", "s2", "s3", "s4", "B"];
  const LONG = STEPS.slice(1).map((id, i): Payment => [STEPS[i]!, id, 100 - i, 1000 + i]);
  const OTHERS = Array.from({ length: 30 }, (_, i): Payment => ["A", `p${i}`, 50 - i, 1100 + i]);
  const NETWORK: Payment[] = [...LONG, ...OTHERS, ["u", "v", 5, 1200]];
  const open = async (options: Parameters<typeof sourceOf>[1] = {}, payments = NETWORK) => {
    const source = sourceOf(payments, { adds: true, graphs: true, pairs: true, ...options });
    const session = new Session({
      source,
      focus: "A",
      axis: "x",
      room: ROOM,
      history: null,
      trace: { hops: 2, way: "both" },
    });
    void session.open("A");
    return { session, source };
  };
  const chosen = (session: Session) => session.getSnapshot().selection;

  it("selects whoever is on the map as soon as they are, and asks nothing more for that", async () => {
    const { session, source } = await open();
    const seeking = session.seek("s2");
    expect(session.getSnapshot().quest).toEqual({ address: "s2", state: "looking" });
    await seeking;
    expect(session.getSnapshot().quest).toBeNull();
    expect(chosen(session)).toEqual({ type: "star", id: "s2" });
    expect(source.asked.filter((question) => /^pair|in 3|out 3/.test(question))).toEqual([]);
    // Somebody in a fold comes out of it.
    await session.arrived;
    expect(starOf(session, "p29")).toBeUndefined();
    await session.seek("p29");
    expect(starOf(session, "p29")).toMatchObject({ hop: 1, home: "A" });
    expect(chosen(session)).toEqual({ type: "star", id: "p29" });
  });

  it("brings somebody from further out onto the map with all the steps in between", async () => {
    const { session } = await open();
    await session.arrived;
    expect(starOf(session, "s3")).toBeUndefined();
    await session.seek("B");
    const { structure, weights } = session.getSnapshot();
    expect(chosen(session)).toEqual({ type: "star", id: "B" });
    expect(legsOf(structure, weights, "B").map(({ inner, outer, value }) => [outer, inner, value])).toEqual(
      LONG.toReversed().map(([from, to, flux]) => [to, from, zats(flux)]),
    );
    // Wherever the centre is from now on, the trail leads there.
    session.recentre("B");
    await session.arrived;
    expect(STEPS.map((id) => starOf(session, id)?.hop)).toEqual([5, 4, 3, 2, 1, 0]);
    // Two hops are only half of it.
    session.reset();
    expect(STEPS.filter((id) => session.has(id))).toEqual(["s3", "s4", "B"]);
  });

  it("knows the months of a trail once somebody looks at a stretch of time", async () => {
    // Everybody on the trail paid once more a hundred days later, so a sum alone does not say when.
    const again = LONG.map(([from, to, flux, time]): Payment => [from, to, flux, time! + 100 * 86_400]);
    const { session } = await open({}, [...NETWORK, ...again]);
    await session.arrived;
    await session.seek("B");
    const undated = () => {
      const { strands } = session.getSnapshot().structure;
      const isLong = ({ first, last }: { first: number; last: number }) => last - first > 31 * 86_400;
      return strands.filter(({ tie }) => tie.lumps.some(isLong)).map(({ tie }) => `${tie.a} ${tie.b}`);
    };
    expect(undated()).toContain("s2 s3");
    await session.byMonth();
    await vi.waitFor(() => expect(undated()).toEqual([]));
  });

  it("says when there is no trail, until somebody does something else", async () => {
    const { session } = await open();
    await session.seek("v");
    expect(session.getSnapshot().quest).toEqual({ address: "v", state: "none" });
    session.select({ type: "star", id: "s1" });
    expect(session.getSnapshot().quest).toBeNull();
    await session.seek("v");
    session.giveUp();
    expect(session.getSnapshot().quest).toBeNull();
    expect(chosen(session)).toEqual({ type: "star", id: "s1" });
  });

  it("drops an answer nobody waits for any more", async () => {
    let answer = () => {};
    const slow = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const { session } = await open({ wait: (address) => (address === "B" ? slow : Promise.resolve()) });
    await session.arrived;
    const seeking = session.seek("B");
    await vi.waitFor(() => expect(session.getSnapshot().quest?.state).toBe("looking"));
    session.select({ type: "star", id: "s1" });
    answer();
    await seeking;
    expect(chosen(session)).toEqual({ type: "star", id: "s1" });
    expect(session.getSnapshot().quest).toBeNull();
    expect(starOf(session, "B")).toBeUndefined();
  });

  it("can try again when the source did not answer", async () => {
    const down = new Set(["B"]);
    const { session } = await open({ down });
    await session.seek("B");
    expect(session.getSnapshot().quest).toEqual({ address: "B", state: "failed" });
    down.clear();
    await session.seek("B");
    expect(chosen(session)).toEqual({ type: "star", id: "B" });
  });

  it("only looks on the map where the source cannot follow the money", async () => {
    const { session, source } = await open({ graphs: false, pairs: false });
    await session.seek("s2");
    expect(chosen(session)).toEqual({ type: "star", id: "s2" });
    await session.seek("B");
    expect(session.getSnapshot().quest).toEqual({ address: "B", state: "none" });
    expect(source.asked.filter((question) => /B$/.test(question))).toEqual([]);
  });
});

describe("a session that follows new blocks", () => {
  const PAST: Payment[] = [
    ["b", "A", 50, 1000],
    ["A", "c", 20, 1100],
    ...Array.from({ length: 6 }, (_, i): Payment => [`s${i}`, "A", 6 - i, 900 + i]),
  ];
  const open = async (payments: Payment[], options: Partial<SessionOptions> = {}) => {
    // Whatever is added to these later is in the next answer.
    const source = sourceOf(payments, { adds: true, graphs: true });
    const session = new Session({ source, focus: "A", axis: "x", room: { ...ROOM, fanout: [3] }, ...options });
    await session.open("A");
    await session.arrived;
    source.asked.length = 0;
    return { session, source };
  };
  const news = (session: Session) =>
    session.getSnapshot().news?.payments.map(({ from, to, value }) => [from, to, value]);

  it("adds what is new to the sums it has, and says who paid whom", async () => {
    const payments = [...PAST];
    const { session, source } = await open(payments);
    const before = session.getSnapshot();
    await session.follow();
    // One short question, and nothing changes when there is no answer to it.
    expect(source.asked).toEqual(["history A"]);
    expect(session.getSnapshot()).toBe(before);

    payments.push(["b", "A", 7, 2000], ["s5", "A", 1, 2001], ["A", "somebody new", 2, 2002]);
    await session.follow();
    expect(news(session)).toEqual([
      ["A", "somebody new", zats(2)],
      [foldId("A", "in"), "A", zats(1)],
      ["b", "A", zats(7)],
    ]);
    const { structure, whole } = session.getSnapshot();
    expect(dealingWith(structure, whole, "A", "b")).toMatchObject({ received: zats(57), count: 2, last: 2000 });
    const { totals } = before.whole;
    expect(whole.totals).toMatchObject({ transfers: totals.transfers + 3, value: totals.value + zats(10) });
    expect(session.getSnapshot().expansions.get("A")!.coverage).toMatchObject({
      read: PAST.length + 3,
      complete: true,
    });

    // The next block has nothing for it, so the news stay what they were.
    const known = session.getSnapshot();
    await session.follow();
    expect(session.getSnapshot()).toBe(known);
  });

  it("counts nothing twice when somebody is asked for their sums afterwards", async () => {
    const payments = [...PAST];
    const { session } = await open(payments);
    payments.push(["b", "A", 7, 2000]);
    await session.follow();
    await session.open("b");
    await session.byMonth();
    const { structure, whole } = session.getSnapshot();
    expect(dealingWith(structure, whole, "A", "b")).toMatchObject({ received: zats(57), count: 2 });
  });

  it("asks for the sums again when more came than fit into an answer", async () => {
    const payments = [...PAST];
    const { session, source } = await open(payments);
    payments.push(...Array.from({ length: 250 }, (_, i): Payment => ["b", "A", 1, 3000 + i]));
    await session.follow();
    expect(source.asked).toEqual(["history A", "sums A"]);
    const { structure, whole } = session.getSnapshot();
    expect(dealingWith(structure, whole, "A", "b")).toMatchObject({ received: zats(300), count: 251 });
  });

  it("leaves a map of sums alone, and one whose centre has changed meanwhile", async () => {
    const payments = [...PAST];
    const plain = await open(payments, { history: null });
    await plain.session.follow();
    expect(plain.source.asked).toEqual([]);

    const { session } = await open(payments);
    payments.push(["b", "A", 7, 2000]);
    const following = session.follow();
    session.recentre("b");
    await following;
    expect(session.getSnapshot().news).toBeNull();
  });
});
