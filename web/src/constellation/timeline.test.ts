import { describe, expect, it } from "vitest";
import { Ledger } from "./ledger";
import { explore } from "./reach";
import { buildStructure, weigh } from "./structure";
import { tx, zats } from "./testkit";
import { histogram, Pace, type Piece, piecesOf, sliceAt, slicesOf, timeMarks } from "./timeline";

const piece = (from: number, to: number, received: number, count = 1, sent = 0): Piece => ({
  from,
  to,
  received,
  sent,
  count,
});

describe("histogram", () => {
  const quarters = [0, 25, 50, 75, 100];
  const received = (pieces: Piece[], edges = quarters) => {
    const bins = histogram(pieces, edges);
    return [bins.map((b) => Math.round(b.received)), bins.map((b) => Math.round(b.averaged.received))];
  };

  it("puts every payment into one slice, the last moment included", () => {
    const bins = histogram([piece(0, 0, 5), piece(10, 10, 0, 1, 3), piece(55, 55, 2), piece(100, 100, 7)], quarters);
    expect(bins.map((b) => [b.received, b.sent, b.count])).toEqual([
      [5, 3, 2],
      [0, 0, 0],
      [2, 0, 1],
      [7, 0, 1],
    ]);
  });

  it("is certain about a sum that moved within one slice", () => {
    expect(received([piece(30, 49, 100, 9)])).toEqual([
      [0, 100, 0, 0],
      [0, 0, 0, 0],
    ]);
  });

  it("spreads one over the slices it may have moved in, and says that these are averages", () => {
    expect(received([piece(10, 90, 80, 9)])).toEqual([
      [15, 25, 25, 15],
      [15, 25, 25, 15],
    ]);
    // Slices of different length get different shares.
    expect(received([piece(0, 100, 100)], [0, 10, 100])[0]).toEqual([10, 90]);
  });

  it("adds up to all that moved, whatever the slices", () => {
    for (const edges of [[0, 100], [0, 3, 97, 100], quarters]) {
      const bins = histogram([piece(3, 97, 100, 12, 60)], edges);
      const sum = (what: "received" | "sent" | "count") => bins.reduce((sum, bin) => sum + bin[what], 0);
      expect([sum("received"), sum("sent"), sum("count")].map(Math.round)).toEqual([100, 60, 12]);
    }
  });
});

describe("slicesOf", () => {
  const at = (iso: string) => Date.parse(iso) / 1000;

  it("are months on an axis of several years", () => {
    const span = { from: at("2021-05-17T10:00:00Z"), to: at("2026-12-22T00:00:00Z") };
    const { edges, months } = slicesOf(span, 900);
    expect(months).toBe(true);
    expect(edges).toHaveLength(69);
    expect([edges[0], edges[1], edges[2], edges.at(-2), edges.at(-1)]).toEqual([
      span.from,
      at("2021-06-01T00:00:00Z"),
      at("2021-07-01T00:00:00Z"),
      at("2026-12-01T00:00:00Z"),
      span.to,
    ]);
    // On a very narrow one two months share a bar.
    expect(slicesOf(span, 120)).toMatchObject({ months: false });
    expect(slicesOf(span, 120).edges).toHaveLength(35);
  });

  it("are equal on a shorter one", () => {
    const { edges, months } = slicesOf({ from: 1000, to: 3000 }, 650);
    expect([edges.length, edges[0], edges[50], edges.at(-1), months]).toEqual([101, 1000, 2000, 3000, false]);
  });

  it("know which of them a moment is in", () => {
    const edges = [0, 10, 40, 50];
    expect([-5, 0, 9, 10, 39, 40, 50, 99].map((time) => sliceAt(edges, time))).toEqual([0, 0, 0, 1, 1, 2, 2, 2]);
  });
});

describe("piecesOf", () => {
  const seen = (height: number) => ({ height, time: height });
  /** B paid A 90 in nine transactions from 100 to 900, and A paid B 10 in one. The last one was read. */
  const structure = () => {
    const ledger = new Ledger();
    const [firstSeen, lastSeen] = [seen(100), seen(900)];
    ledger.learn({
      address: "A",
      counterparties: 1,
      edges: [
        { from: "B", to: "A", value: "9000000000", txCount: 10, firstSeen, lastSeen },
        { from: "A", to: "B", value: "1000000000", txCount: 0, firstSeen, lastSeen },
      ],
      next: null,
    });
    ledger.add("A", { items: [tx(20, ["B"], 900)], next: "more" });
    const reach = explore(ledger, {
      focus: "A",
      plan: { hops: 1, way: "both", fanout: [9], opened: 9, asks: 9, stars: 9 },
      opened: new Set(),
      closed: new Set(),
      skip: new Set(),
      keep: new Set(),
      isLandmark: () => false,
      rewards: false,
    });
    return buildStructure(ledger, reach);
  };
  const map = structure();
  const of = (id: string, min = 0n) =>
    piecesOf(map, weigh(map, { window: null, min }), map.indexOf.get(id) ?? -1).map(
      ({ received, sent, from, to, count }) => `${from} to ${to}: received ${received}, sent ${sent} in ${count}`,
    );

  it("are payments and sums, as the star in question sees them", () => {
    expect(of("A")).toEqual(["900 to 900: received 20, sent 0 in 1", "100 to 900: received 70, sent 10 in 9"]);
    expect(of("B")).toEqual(["900 to 900: received 0, sent 20 in 1", "100 to 900: received 10, sent 70 in 9"]);
    expect(of("nobody")).toEqual([]);
  });

  it("leave out what the filter leaves out", () => {
    expect(of("A", zats(101))).toEqual([]);
  });
});

describe("timeMarks", () => {
  /** Without a zone these are times where the visitor is. */
  const at = (iso: string) => Date.parse(iso) / 1000;
  const labels = (from: string, to: string, width = 900) =>
    timeMarks({ from: at(from), to: at(to) }, width).flatMap((mark) => mark.label ?? []);

  it("names the day once and then only the hours", () => {
    expect(labels("2026-12-21T01:40:00", "2026-12-21T14:20:00")).toEqual([
      "21 Dec 2026, 02:00",
      "04:00",
      "05:00",
      "06:00",
      "07:00",
      "08:00",
      "09:00",
      "10:00",
      "11:00",
      "12:00",
      "13:00",
      "14:00",
    ]);
    expect(labels("2026-12-21T09:00:00", "2026-12-22T09:00:00", 700)).toContain("22 Dec, 00:00");
  });

  it("names the year once, and again when it changes", () => {
    const days = labels("2026-12-10T00:00:00", "2027-01-20T00:00:00", 800);
    expect(days[0]).toMatch(/^\d+ Dec 2026$/);
    expect(days.filter((label) => label.includes("2027"))).toHaveLength(1);
    const months = labels("2025-10-20T00:00:00", "2026-07-02T00:00:00", 800);
    expect(months.slice(0, 4)).toEqual(["Nov 2025", "Dec", "Jan 2026", "Feb"]);
    expect(labels("2018-02-01T00:00:00", "2026-12-01T00:00:00", 800)).toContain("2024");
  });

  it("keeps to midnight where the visitor is, also when summer time begins and ends", () => {
    const days = ["8 Mar 2026", "9 Mar", "10 Mar", "11 Mar", "12 Mar"];
    expect(labels("2026-03-07T12:00:00", "2026-03-12T12:00:00", 500)).toEqual(days);
    const later = ["1 Nov 2026", "2 Nov", "3 Nov", "4 Nov", "5 Nov"];
    expect(labels("2026-10-31T12:00:00", "2026-11-05T12:00:00", 500)).toEqual(later);
  });

  it("never lets labels touch or leave the axis, at any length and width", () => {
    const end = at("2026-12-22T07:13:20Z");
    for (const length of [1, 50, 3000, 18_000, 90_000, 260_000, 2e6, 9e6, 4e7, 2.5e8]) {
      for (const width of [220, 330, 640, 930, 1500]) {
        const marks = timeMarks({ from: end - length, to: end }, width).filter((mark) => mark.label !== null);
        let right = Number.NEGATIVE_INFINITY;
        for (const { x, label, middle } of marks) {
          const half = label!.length * 3;
          expect(middle - half).toBeGreaterThan(right);
          expect(middle - half).toBeGreaterThanOrEqual(-12);
          expect(middle + half).toBeLessThanOrEqual(width + 12);
          // The label still covers the moment it names.
          expect(Math.abs(middle - x)).toBeLessThanOrEqual(half);
          right = middle + half;
        }
        expect(marks.length).toBeGreaterThan(0);
      }
    }
  });
});

describe("Pace", () => {
  // A burst, a long silence, then one more.
  const list = Object.entries({ a: 0, b: 1, c: 2, c2: 2, d: 1000 });
  const pace = new Pace(
    list.map(([beat, time]) => ({ beat: beat.charAt(0), time })),
    { from: 0, to: 1000 },
  );

  it("only ever moves forward and covers the whole span", () => {
    expect(pace.timeAt(0)).toBe(0);
    expect(pace.timeAt(1)).toBe(1000);
    let previous = -1;
    for (let p = 0; p <= 1.0001; p += 0.01) {
      const time = pace.timeAt(p);
      expect(time).toBeGreaterThanOrEqual(previous);
      previous = time;
    }
  });

  it("hurries through silence and gives bursts their time", () => {
    // Three of the four transactions are in the first 0.2% of the span.
    expect(pace.progressAt(2)).toBeGreaterThan(0.35);
    expect(pace.timeAt(0.3)).toBeLessThan(3);
  });

  it("plays transfers in order, and those of one transaction together", () => {
    expect([...pace.cues]).toEqual([...pace.cues].sort((a, b) => a - b));
    expect(pace.cues[2]).toBe(pace.cues[3]);
    expect(pace.beats).toBe(4);
    expect(pace.playedBy(0)).toBe(0);
    expect(pace.playedBy(pace.cues[2]!)).toBe(4);
    expect(pace.playedBy(1)).toBe(5);
  });

  it("finds the progress that belongs to a moment", () => {
    for (const time of [0, 0.5, 1.7, 2, 400, 999, 1000])
      expect(pace.timeAt(pace.progressAt(time))).toBeCloseTo(time, 5);
  });

  it("gives most of the time to what it is about, and hurries through what came before", () => {
    // For six tenths of the time only others dealt with each other, and later they still do.
    const happenings = Array.from({ length: 100 }, (_, i) => ({
      beat: `${i}`,
      time: i * 10,
      aside: i < 60 || i % 2 > 0,
    }));
    const span = { from: 0, to: 1000 };
    const plain = new Pace(happenings, span);
    const focused = new Pace(happenings, span, 600);
    expect(
      new Pace(
        happenings.map((one) => ({ ...one, aside: false })),
        span,
      ).progressAt(600),
    ).toBeCloseTo(0.6, 1);
    expect(plain.progressAt(600)).toBeLessThan(0.55);
    expect(focused.progressAt(600)).toBeLessThan(0.37);
    expect(focused.beats).toBeCloseTo(80 / 4 + 20, 5);
    expect(focused.timeAt(1)).toBe(1000);
  });
});
