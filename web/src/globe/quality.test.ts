import { describe, expect, it } from "vitest";
import { CRAWL, GAP, Governor } from "./quality";

/** What the governor says, frame by frame, until it asks for less or `frames` have gone by. */
function run(interval: number | ((n: number) => number), frames: number): { after: number; pace: number } {
  const governor = new Governor();
  let after = 0;
  for (let n = 0; n < frames; n++) {
    const time = typeof interval === "number" ? interval : interval(n);
    after += time;
    const pace = governor.frame(time);
    if (pace > 0) return { after, pace };
  }
  return { after, pace: 0 };
}

describe("the governor", () => {
  it("leaves a globe alone that keeps up with the display", () => {
    expect(run(16.7, 5000).pace).toBe(0);
    // A few slow frames now and then, as when a list is drawn.
    expect(run((n) => (n % 60 < 3 ? 60 : 16.7), 5000).pace).toBe(0);
  });

  it("asks for less when frames keep taking too long", () => {
    const slow = run(40, 5000);
    expect(slow.pace).toBeGreaterThan(22);
    expect(slow.pace).toBeLessThan(CRAWL);
    expect(slow.after).toBeLessThan(5000);
    expect(run(180, 5000).pace).toBeGreaterThan(CRAWL);
  });

  it("does not mistake the page's own work, or a tab that comes back, for slow drawing", () => {
    expect(run((n) => (n % 200 === 0 ? 1200 : 16.7), 5000).pace).toBe(0);
    expect(run((n) => (n < 2 ? 60_000 : 16.7), 5000).pace).toBe(0);
  });

  it("notices within seconds that every frame holds the page up", () => {
    const stuck = run(1500, 100);
    expect(stuck.pace).toBeGreaterThan(GAP);
    expect(stuck.after).toBeLessThanOrEqual(4500);
    expect(run(300, 100).after).toBeLessThan(3000);
  });
});
