import { describe, expect, it } from "vitest";
import type { Transfer } from "./ledger";
import { histogram, Pace, timeMarks } from "./timeline";

const move = (txid: string, time: number, flux = 1): Transfer => ({
  txid,
  from: "A",
  to: "B",
  height: time,
  time,
  kind: "transfer",
  value: BigInt(flux) * 100_000_000n,
  flux,
  estimated: false,
});

describe("histogram", () => {
  const list = [move("a", 0, 5), move("b", 10, 3), move("c", 55, 2), move("d", 100, 7)];

  it("sorts every transfer into one slice, the last moment included", () => {
    const bins = histogram(list, { from: 0, to: 100 }, 4, (i) => (i === 1 ? -1 : 1));
    expect(bins.map((b) => [b.received, b.sent, b.count])).toEqual([
      [5, 3, 2],
      [0, 0, 0],
      [2, 0, 1],
      [7, 0, 1],
    ]);
  });

  it("leaves out what is not on the map", () => {
    const bins = histogram(list, { from: 0, to: 100 }, 1, (i) => (i === 3 ? null : 0));
    expect(bins[0]).toMatchObject({ other: 10, count: 3 });
  });

  it("marks where ties begin of which only the sum is known", () => {
    const bins = histogram(list, { from: 0, to: 100 }, 4, () => 0, [0, 30, 31, 100, 400]);
    expect(bins.map((b) => b.formed)).toEqual([1, 2, 0, 1]);
    expect(bins.map((b) => b.count)).toEqual([2, 0, 1, 1]);
  });
});

describe("timeMarks", () => {
  const at = (iso: string) => Date.parse(iso) / 1000;
  const labels = (from: string, to: string, width = 900) =>
    timeMarks({ from: at(from), to: at(to) }, width).flatMap((mark) => mark.label ?? []);

  it("names the day once and then only the hours", () => {
    expect(labels("2026-12-21T01:40:00Z", "2026-12-21T14:20:00Z")).toEqual([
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
    expect(labels("2026-12-21T09:00:00Z", "2026-12-22T09:00:00Z", 700)).toContain("22 Dec, 00:00");
  });

  it("names the year once, and again when it changes", () => {
    const days = labels("2026-12-10T00:00:00Z", "2027-01-20T00:00:00Z", 800);
    expect(days[0]).toMatch(/^\d+ Dec 2026$/);
    expect(days.filter((label) => label.includes("2027"))).toHaveLength(1);
    const months = labels("2025-10-20T00:00:00Z", "2026-07-02T00:00:00Z", 800);
    expect(months.slice(0, 4)).toEqual(["Nov 2025", "Dec", "Jan 2026", "Feb"]);
    expect(labels("2018-02-01T00:00:00Z", "2026-12-01T00:00:00Z", 800)).toContain("2024");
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
});
