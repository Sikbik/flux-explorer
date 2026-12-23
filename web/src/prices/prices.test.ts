import { afterEach, describe, expect, it, vi } from "vitest";
import { priceAt } from "./client";
import { changeSince, formatPrice, formatUsd, highestPrice, latestPrice, worth } from "./daily";
import { decodeSlots, monthOf, monthStart, slotOf } from "./format";

const DAY = 86_400;
const SERVICE = "https://prices.example/v1";

/** What a web server gives for a path that it doesn't know. */
const page = () => new Response("<!doctype html>", { headers: { "content-type": "text/html" } });

/** A fresh client behind a server with this configuration, or without any, and what it asks. */
async function clientWith(config: object | null, answer: (url: string) => Response) {
  vi.resetModules();
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    if (url !== "/config.json") return answer(url);
    return config ? Response.json(config) : page();
  });
  return { client: await import("./client"), asked };
}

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

describe("daily figures", () => {
  const daily = { from: 18767, close: [2, 4, 1, null, 3] };

  it("takes the newest price, the highest, and the change since a day", () => {
    expect(latestPrice(daily)).toBe(3);
    expect(latestPrice({ from: 1, close: [5, null] })).toBe(5);
    expect(highestPrice(daily)).toEqual({ price: 4, time: 18768 * DAY });
    expect(changeSince(daily, 4)).toBeCloseTo(0.5);
    expect(changeSince(daily, 1)).toBe(null);
  });

  it("writes sums of money, and prices to three figures", () => {
    expect([17_300_000, 69_603.4, 2.7345, 0.908, 0.001, 0].map(formatUsd)).toEqual([
      "$17.3M",
      "$69,603",
      "$2.73",
      "$0.91",
      "under $0.01",
      "$0.00",
    ]);
    expect([3.11766, 0.039881, 0.1, 0.02].map(formatPrice)).toEqual(["$3.12", "$0.0399", "$0.10", "$0.02"]);
    expect(worth("100000000", 0.5)).toBe("≈\u00a0$0.50");
    expect(worth("1", 0.04)).toBe("under $0.01");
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

  it("reads only the months asked about, from the service that the server names", async () => {
    const { client, asked } = await clientWith({ prices: SERVICE }, (url) => {
      if (url !== `${SERVICE}/index.json`) return new Response(monthBytes(30 * 288, { 0: 0.5 }));
      const months = { "2026-11": {}, "2026-10": {}, "2020-01": {} };
      return Response.json({ step: 300, source: "Test", license: "none", months });
    });
    const prices = await client.loadPrices([monthStart("2026-11") + 100]);
    expect(prices!.at(monthStart("2026-11") + 100)).toBe(0.5);
    const wanted = ["2026-10.bin", "2026-11.bin", "index.json"].map((name) => `${SERVICE}/${name}`);
    expect(asked.sort()).toEqual(["/config.json", ...wanted]);
  });

  it("is null where the service gives none", async () => {
    const { client, asked } = await clientWith({ prices: SERVICE }, page);
    expect(await client.loadPrices([0])).toBe(null);
    expect(await client.loadDaily()).toBe(null);
    expect(asked).toEqual(["/config.json", `${SERVICE}/index.json`, `${SERVICE}/daily.json`]);
  });

  it("asks nobody where there is no service", async () => {
    for (const config of [{ prices: null }, {}, null]) {
      const { client, asked } = await clientWith(config, page);
      expect(await client.pricesUrl()).toBe(null);
      expect(await client.loadPrices([0])).toBe(null);
      expect(await client.loadDaily()).toBe(null);
      expect(asked).toEqual(["/config.json"]);
    }
  });
});
