import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPrices, PRICES_URL, priceAt } from "./client";
import { decodeSlots, monthOf, monthStart, slotOf } from "./format";

const DAY = 86_400;

/** A month's file, with a price in the slots named and none in the rest. */
function monthBytes(slots: number, prices: Record<number, number>): ArrayBuffer {
  const view = new DataView(new ArrayBuffer(slots * 4));
  for (let i = 0; i < slots; i++) view.setFloat32(i * 4, prices[i] ?? Number.NaN, true);
  return view.buffer;
}

describe("price months", () => {
  it("finds the month and the slot of a time", () => {
    expect(monthOf(monthStart("2027-01") - 1)).toBe("2026-12");
    expect(slotOf("2026-12", monthStart("2026-12") + 599)).toBe(1);
  });

  it("reads the service's files", () => {
    const values = decodeSlots(monthBytes(3, { 0: 0.5, 2: 1.25 }));
    expect([values[0], values[2]]).toEqual([0.5, 1.25]);
    expect(Number.isNaN(values[1])).toBe(true);
  });
});

describe("pricing", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("takes the last price before a gap, across months, but not an old one", () => {
    const december = decodeSlots(monthBytes(31 * 288, { [31 * 288 - 1]: 0.25 }));
    const january = decodeSlots(monthBytes(31 * 288, {}));
    const months = new Map([
      ["2026-12", december],
      ["2027-01", january],
    ]);
    expect(priceAt(months, monthStart("2027-01") + 3_600)).toBe(0.25);
    expect(priceAt(months, monthStart("2027-01") + 2 * DAY)).toBe(null);
  });

  it("reads only the months asked about, from the price service", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      asked.push(url);
      if (url === `${PRICES_URL}/index.json`) {
        const months = { "2026-11": {}, "2026-10": {}, "2020-01": {} };
        return Response.json({ step: 300, source: "Test", license: "none", months });
      }
      return new Response(monthBytes(30 * 288, { 0: 0.5 }));
    });
    const prices = await loadPrices([monthStart("2026-11") + 100]);
    expect(prices!.at(monthStart("2026-11") + 100)).toBe(0.5);
    const wanted = ["2026-10.bin", "2026-11.bin", "index.json"].map((name) => `${PRICES_URL}/${name}`);
    expect(asked.sort()).toEqual(wanted);
  });

  it("is null where the service gives none", async () => {
    vi.stubGlobal("fetch", async () => new Response("<!doctype html>", { headers: { "content-type": "text/html" } }));
    expect(await loadPrices([0])).toBe(null);
  });

  it("asks only a service the server's policy lets the browser reach", () => {
    const server = readFileSync(new URL("../../../server/crates/response/src/lib.rt", import.meta.url), "utf8");
    const allowed = /connect-src ([^;]*);/.exec(server.replaceAll(/\\\n\s*/g, ""))?.[1]?.split(" ") ?? [];
    expect(allowed).toContain(new URL(PRICES_URL).origin);
  });
});
