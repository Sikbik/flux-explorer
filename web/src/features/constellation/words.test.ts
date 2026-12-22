import { describe, expect, it } from "vitest";
import { Session, type SessionOptions } from "@/constellation/session";
import { legsOf } from "@/constellation/structure";
import { type Payment, sourceOf } from "@/constellation/testkit";
import { busyLine, circleLine, coverageLine, describeStar, narrowest, starOf, trailLine, walkLine } from "./words";

const A = "t1AAAAcentre";
const B = "t1BBBBfirst";
const C = "t1CCCCsecond";
/** C paid B, who paid the centre A more than that. */
const TRAIL: Payment[] = [
  [C, B, 30, 86_400],
  [B, A, 50, 172_800],
];

const mapOf = async (payments: Payment[], options: Partial<SessionOptions> = {}, depth?: number, graphs = false) => {
  const source = sourceOf(payments, { adds: true, graphs, depth });
  const session = new Session({ source, focus: A, axis: "x", trace: { hops: 2, way: "both" }, ...options });
  await session.open(A);
  await session.arrived;
  return session.getSnapshot();
};

describe("the words of the map", () => {
  it("tell a trail in the direction the money took, with its narrowest step", async () => {
    const snapshot = await mapOf(TRAIL);
    expect(trailLine(snapshot, C)).toBe(
      "Trail to the centre: t1CCCC…cond paid t1BBBB…irst 30 FLUX, t1BBBB…irst paid the centre 50 FLUX",
    );
    expect(narrowest(legsOf(snapshot.structure, snapshot.weights, C))).toBe(3_000_000_000n);
    // One step is no trail.
    expect(trailLine(snapshot, B)).toBeNull();
    expect(trailLine(snapshot, A)).toBeNull();
  });

  it("claim no amount for a trail on which the money turned around", async () => {
    const legs = legsOf(...(await legsArguments()));
    expect(legs.map((leg) => leg.inward)).toEqual([true, false]);
    expect(narrowest(legs)).toBeNull();

    async function legsArguments() {
      const source = sourceOf(
        [
          [A, B, 50, 2],
          ["t1DDDDother", B, 9, 3],
        ],
        { adds: true },
      );
      const session = new Session({ source, focus: A, axis: "x" });
      await session.open(A);
      await session.open(B);
      const { structure, weights } = session.getSnapshot();
      return [structure, weights, "t1DDDDother"] as const;
    }
  });

  it("say what the map is built from", async () => {
    // The one on the last orbit was not asked itself.
    const two = await mapOf(TRAIL);
    expect([coverageLine(two), coverageLine(two, true)]).toEqual([
      "Built from the whole history of 2 addresses",
      "Built from whole histories",
    ]);
    const near = { trace: { hops: 1, way: "both" }, history: null } as const;
    expect(coverageLine(await mapOf(TRAIL, near))).toBe("Built from the whole history of this address");
    const many = Array.from({ length: 130 }, (_, i): Payment => [A, `t1p${i}`, 130 - i, 1000 - i]);
    const cut = await mapOf(many, near, 25);
    expect(coverageLine(cut)).toBe("Built from the newest 25 transactions of this address");
    expect(coverageLine(cut, true)).toBe("Newest 25 transactions");
    // More than fit into one answer, and nobody asked for the others.
    const part = await mapOf(many, near);
    expect(coverageLine(part)).toBe("Knows 100 of the 130 addresses this one dealt with, the largest among them");
    expect(coverageLine(part, true)).toBe("Knows 100 of 130 relationships");
    const further = await mapOf([...many, ["t1p0", C, 5, 1000]], { history: null });
    expect(coverageLine(further)).toMatch(
      /^Built from the whole history of \d+ addresses, with 100 of the centre's 130 relationships$/,
    );
    expect(coverageLine(await mapOf([]))).toBe("This address has no transactions");
  });

  it("say what is left at an address, where a graph has told", async () => {
    // Five more, so that a graph is worth it.
    const payments = [...TRAIL, ...Array.from({ length: 5 }, (_, i): Payment => [`t1payer${i}`, A, 1, 172_800])];
    const snapshot = await mapOf(payments, {}, undefined, true);
    expect(describeStar(snapshot, A)).toContain("Holds 55 FLUX now");
    // B passed on more than it got here.
    expect(describeStar(snapshot, B)).toEqual([
      "Received 30 FLUX",
      "Sent 50 FLUX",
      "2 transfers, last on 3 Jan 1970",
      "Holds nothing now",
      "Double click to expand",
    ]);
    expect(describeStar(await mapOf(TRAIL), B).join()).not.toContain("Holds");
  });

  it("say how far the walk got, and what it left out", async () => {
    expect(walkLine(await mapOf(TRAIL))).toBe("2 addresses within 2 hops");
    const crowd = Array.from({ length: 230 }, (_, i): Payment => [`t1c${i}`, B, 1, 1000 + i]);
    const snapshot = await mapOf([...crowd, [B, A, 50, 9000]]);
    expect(walkLine(snapshot)).toBe("1 address within 2 hops, one is too busy to follow");
    const star = starOf(snapshot, B)!;
    expect(busyLine(star)).toBe("Deals with 231 others");
    expect(circleLine(star)).toBe("Dealt with 231 others in all, 1 of them on this map");
  });
});
