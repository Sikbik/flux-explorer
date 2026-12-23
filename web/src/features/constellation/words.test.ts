import { describe, expect, it } from "vitest";
import { Session, type SessionOptions } from "@/constellation/session";
import { legsOf } from "@/constellation/structure";
import { type Payment, sourceOf } from "@/constellation/testkit";
import {
  busyLine,
  circleLine,
  coverageLine,
  dateOf,
  describeStar,
  formatRange,
  newsLine,
  starOf,
  trailLine,
  trailNotes,
  walkLine,
} from "./words";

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

describe("a date on the map", () => {
  const at = (iso: string) => Date.parse(iso) / 1000;

  it("is the visitor's", () => {
    expect(dateOf(at("2026-11-12T03:00:00Z"))).toBe("11 Nov 2026");
    expect(formatRange(at("2026-11-12T03:00:00Z"), at("2026-11-12T15:00:00Z"))).toBe("11 Nov 2026 to 12 Nov 2026");
    expect(formatRange(at("2026-11-12T15:00:00Z"), at("2026-11-12T16:00:00Z"))).toBe("12 Nov 2026");
  });

  it("stays in its month where only the month is known", () => {
    expect(formatRange(at("2026-11-01T00:00:00Z"), at("2026-11-30T23:59:59Z"))).toBe("1 Nov 2026 to 30 Nov 2026");
  });
});

describe("the words of the map", () => {
  it("tell a trail in the direction the money took, with its narrowest step", async () => {
    const snapshot = await mapOf(TRAIL);
    expect(trailLine(snapshot, C)).toBe(
      "Trail to the centre: t1CCCC…cond paid t1BBBB…irst 30 FLUX, t1BBBB…irst paid the centre 50 FLUX",
    );
    expect(trailNotes(snapshot, legsOf(snapshot.structure, snapshot.weights, C))).toEqual([
      "At most 30 FLUX can have gone all the way.",
    ]);
    // One step is no trail.
    expect(trailLine(snapshot, B)).toBeNull();
    expect(trailLine(snapshot, A)).toBeNull();
  });

  it("claim no amount for a trail on which the money turned around, or was passed on too early", async () => {
    const D = "t1DDDDother";
    const notesOn = async (...payments: Payment[]) => {
      const session = new Session({ source: sourceOf(payments, { adds: true }), focus: A, axis: "x" });
      await session.open(A);
      await session.open(B);
      const snapshot = session.getSnapshot();
      return trailNotes(snapshot, legsOf(snapshot.structure, snapshot.weights, D));
    };
    expect(await notesOn([A, B, 50, 2], [D, B, 9, 3])).toEqual(["Both paid t1BBBB…irst."]);
    expect(await notesOn([B, A, 50, 2], [B, D, 9, 3])).toEqual(["Both were paid by t1BBBB…irst."]);
    expect(await notesOn([D, B, 9, 3], [B, A, 50, 2])).toEqual([
      "The money was passed on before it came, so none of it went all the way.",
    ]);
    expect(await notesOn([D, B, 9, 2], [B, A, 50, 3])).toEqual(["At most 9 FLUX can have gone all the way."]);
  });

  it("tell what a new block brought", async () => {
    const payments = [...TRAIL, ...Array.from({ length: 9 }, (_, i): Payment => [`t1small${i}`, A, 10 - i, 500 + i])];
    const source = sourceOf(payments, { adds: true });
    const room = { fanout: [2], opened: 2, asks: 9, stars: 99 };
    const session = new Session({ source, focus: A, axis: "x", room });
    await session.open(A);
    const next = async (...block: Payment[]) => {
      payments.push(...block);
      await session.follow();
      return newsLine(session.getSnapshot());
    };
    expect(newsLine(session.getSnapshot())).toBe("");
    expect(await next([B, A, 7, 200_000])).toBe("Just now t1BBBB…irst paid the centre 7 FLUX");
    expect(await next(["t1small8", A, 0.5, 200_001])).toBe("Just now a smaller address paid the centre 0.5 FLUX");
    expect(await next([A, B, 3, 200_002], [B, A, 4, 200_003])).toBe("Just now 2 transfers moved 7 FLUX");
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
      "2 transfers, last on 2 Jan 1970",
      "Holds nothing now",
      "Double click to expand",
    ]);
    expect(describeStar(await mapOf(TRAIL), B).join()).not.toContain("Holds");
  });

  it("say how far the walk got, and what it left out", async () => {
    expect(walkLine(await mapOf(TRAIL))).toBe("2 addresses within 2 hops");
    const crowd = Array.from({ length: 530 }, (_, i): Payment => [`t1c${i}`, B, 1, 1000 + i]);
    const snapshot = await mapOf([...crowd, [B, A, 50, 9000]]);
    expect(walkLine(snapshot)).toBe("1 address within 2 hops, one is too busy to follow");
    const star = starOf(snapshot, B)!;
    expect(busyLine(star)).toBe("Deals with 531 others");
    expect(circleLine(star)).toBe("Dealt with 531 others in all, 1 of them on this map");
  });
});
