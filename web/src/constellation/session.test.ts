import { describe, expect, it } from "vitest";
import { DEV_FUND_ADDRESS } from "@/chain/protocol";
import { type AddressTx, type ChainSource, SourceError } from "@/data/contract";
import { PROTOCOL } from "./ledger";
import { footprint } from "./look";
import { Session, UNFOLD_STEP } from "./session";
import { foldId } from "./structure";

const FLUX = 100_000_000;

/** A small made-up network: A pays forty addresses, one of which (p0) goes on to pay others. */
const HISTORIES: Record<string, AddressTx[]> = {
  A: [
    ...Array.from({ length: 40 }, (_, i) => entry(`a${i}`, -(400 - i * 10), [`p${i}`], 5000 - i * 50)),
    entry("dev", 1, [DEV_FUND_ADDRESS], 10),
    { ...entry("reward", 9, [], 9000), kind: "coinbase" },
  ],
  p0: [
    entry("a0", 400, ["A"], 5000),
    ...Array.from({ length: 6 }, (_, i) => entry(`b${i}`, -10, [`q${i}`], 6000 + i)),
    entry("b-loop", -5, ["p39"], 6100),
  ],
};

function entry(txid: string, flux: number, counterparties: string[], time: number): AddressTx {
  return { txid, height: time, time, kind: "transfer", delta: String(flux * FLUX), counterparties };
}

const source = {
  id: "demo",
  addressTxs: async (address: string) => {
    const items = HISTORIES[address];
    if (!items) throw new SourceError(address === "down" ? "unavailable" : "notFound", "no such address");
    return { items, next: null };
  },
} as unknown as ChainSource;

const start = async (focus = "A") => {
  const session = new Session({ source, focus, axis: "x", room: { centre: 20, others: 8 } });
  await session.open(focus);
  return session;
};
const ids = (session: Session) => session.getSnapshot().structure.stars.map((star) => star.id);

describe("Session", () => {
  it("opens the centre, folds the small ones and keeps landmarks out of the fold", async () => {
    const session = await start();
    const { structure, places, expansions } = session.getSnapshot();
    expect(ids(session)).toContain(DEV_FUND_ADDRESS);
    expect(structure.stars.at(-1)).toMatchObject({ id: foldId("A", "out"), kind: "fold" });
    expect(structure.stars.at(-1)!.members).toHaveLength(20);
    expect(places.size).toBe(structure.stars.length);
    expect(expansions.get("A")).toMatchObject({ state: "ready", read: 42 });
  });

  it("letters the addresses that dealt most with the centre", async () => {
    const session = await start();
    const { letters } = session.getSnapshot();
    expect([letters.get("p0"), letters.get("p1"), letters.get("p2")]).toEqual(["α", "β", "γ"]);
    expect(letters.size).toBeLessThanOrEqual(24);
    expect(letters.has("A")).toBe(false);
  });

  it("opens another star without moving the rest", async () => {
    const session = await start();
    const before = session.getSnapshot().places;
    await session.open("p0");
    const after = session.getSnapshot();
    expect(ids(session)).toEqual(expect.arrayContaining(["q0", "q5"]));
    // It turns out p0 also paid p39, which was folded: that link brings it out.
    expect(ids(session)).toContain("p39");
    for (const [id, p] of before) {
      if (id === "p0") continue;
      const now = after.places.get(id)!;
      expect(Math.hypot(now.x - p.x, now.y - p.y)).toBeLessThan(16);
    }
    // The payment both sides know about is counted once.
    const flows = after.structure.transfers.filter((t) => t.txid === "a0");
    expect(flows).toHaveLength(1);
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
    session.select({ type: "star", id: foldId("A", "out") });
    session.unfold(foldId("A", "out"));
    expect(ids(session)).toContain(`p${20 + UNFOLD_STEP - 1}`);
    expect(session.getSnapshot().selection).toBeNull();
    session.pull("p39");
    expect(ids(session)).toContain("p39");
  });

  it("adds the protocol as a source when block rewards are shown", async () => {
    const session = await start();
    expect(ids(session)).not.toContain(PROTOCOL);
    session.setRewards(true);
    expect(ids(session)).toContain(PROTOCOL);
    expect(session.getSnapshot().span!.to).toBe(9000);
    session.setRewards(false);
    expect(ids(session)).not.toContain(PROTOCOL);
  });

  it("shows block rewards by itself when there is nothing else", async () => {
    HISTORIES.fund = [1, 2, 3].map((i) => ({ ...entry(`r${i}`, 1, [], i), kind: "coinbase" as const }));
    const session = await start("fund");
    expect(ids(session)).toEqual(["fund", PROTOCOL]);
    session.reset();
    expect(ids(session)).toEqual(["fund", PROTOCOL]);
  });

  it("makes room for FluxNodes it hears about later", async () => {
    const session = await start();
    const before = session.getSnapshot();
    const fleet = { cumulus: 12, nimbus: 5, stratus: 2 };
    session.setFleets(new Map([["p7", fleet]]));
    const after = session.getSnapshot();
    expect(after.structure).toBe(before.structure);
    expect(after.weights).toBe(before.weights);
    const centre = after.places.get("p7")!;
    for (const star of after.structure.stars) {
      const p = after.places.get(star.id)!;
      if (star.id !== "p7") expect(Math.hypot(p.x - centre.x, p.y - centre.y)).toBeGreaterThan(footprint(5, fleet) + 5);
      const was = before.places.get(star.id)!;
      expect(Math.hypot(p.x - was.x, p.y - was.y)).toBeLessThan(30);
    }
    // The registry is read again every few minutes. The same news moves nothing.
    session.setFleets(new Map([["p7", { ...fleet, cumulus: 13 }]]));
    expect(session.getSnapshot().places).toBe(after.places);
  });

  it("filters without touching the structure", async () => {
    const session = await start();
    const { structure } = session.getSnapshot();
    session.setFilter({ min: BigInt(300 * FLUX) });
    session.setFilter({ window: { from: 4900, to: 5000 } });
    const after = session.getSnapshot();
    expect(after.structure).toBe(structure);
    expect(after.weights.totals.transfers).toBe(3);
  });

  it("changes the centre and keeps the map", async () => {
    const session = await start();
    const before = session.getSnapshot().places.get("p3")!;
    session.recentre("p0");
    await new Promise((resolve) => setTimeout(resolve));
    const after = session.getSnapshot();
    expect(after.focus).toBe("p0");
    expect(after.structure.stars[0]!.id).toBe("p0");
    expect(ids(session)).toEqual(expect.arrayContaining(["A", "p3", "q0"]));
    expect(Math.hypot(after.places.get("p3")!.x - before.x, after.places.get("p3")!.y - before.y)).toBeLessThan(16);
  });

  it("starts over", async () => {
    const session = await start();
    const fresh = ids(session);
    await session.open("p0");
    session.setFilter({ min: 1n });
    session.setRewards(true);
    session.reset();
    expect(ids(session)).toEqual(fresh);
    expect(session.getSnapshot()).toMatchObject({ rewards: false, filter: { window: null, min: 0n } });
  });

  it("shows an unused address as an empty map and a broken source as an error", async () => {
    const empty = await start("nobody");
    expect(empty.getSnapshot().expansions.get("nobody")).toMatchObject({ state: "ready", read: 0 });
    expect(ids(empty)).toEqual(["nobody"]);
    const broken = await start("down");
    expect(broken.getSnapshot().expansions.get("down")!.state).toBe("error");
  });

  it("keeps what it read before a failure, and goes on from there", async () => {
    let fails = true;
    const pages: Record<string, unknown> = {
      start: { items: [entry("t1", -5, ["x"], 20)], next: "more" },
      more: { items: [entry("t0", -5, ["y"], 10)], next: null },
    };
    const shaky = {
      id: "demo",
      addressTxs: async (_: string, { cursor }: { cursor: string | null }) => {
        if (cursor === "more" && fails) throw new SourceError("unavailable", "no answer");
        return pages[cursor ?? "start"];
      },
    } as unknown as ChainSource;
    const session = new Session({ source: shaky, focus: "A", axis: "x" });
    await session.open("A");
    expect(session.getSnapshot().expansions.get("A")).toMatchObject({ state: "error", read: 1 });
    expect(ids(session)).toEqual(["A", "x"]);
    fails = false;
    await session.retry("A");
    expect(session.getSnapshot().expansions.get("A")).toMatchObject({ state: "ready", read: 2 });
    expect(ids(session).sort()).toEqual(["A", "x", "y"]);
  });
});
