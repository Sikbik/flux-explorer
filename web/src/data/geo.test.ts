import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainSource } from "@/data/contract";
import type { Locations } from "./geo";

// Rows in the format of the stats service; the addresses are from the documentation ranges.
const place = {
  lat: 50.1109,
  lon: 8.68213,
  country: "Germany",
  countryCode: "DE",
  region: "HE",
  regionName: "Hesse",
  org: "Example Cloud, block 12",
  isp: "Example ISP",
  asn: "AS64496 Example Hosting GmbH",
  hosting: true,
};
const rows = [
  { ip: "192.0.2.1:16137", geolocation: place },
  { ip: "192.0.2.1:16147", geolocation: { ...place, lat: 1 } },
  { ip: "192.0.2.2", geolocation: { ...place, asn: "", regionName: "", hosting: undefined } },
  { ip: "192.0.2.3", geolocation: { ...place, lat: 0, lon: 0 } },
  { ip: "192.0.2.4", geolocation: null },
  { ip: "192.0.2.5" },
  { ip: "192.0.2.6", geolocation: { lat: -33.9, lon: 151.2 } },
];

const chain = {} as ChainSource;

/** A fresh copy of the module, which remembers its last answer. */
async function freshModule() {
  vi.resetModules();
  return import("./geo");
}

const serve = (...answers: (Response | Error)[]) => {
  const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
    init?.signal?.throwIfAborted();
    const answer = answers.shift() ?? new Error("offline");
    if (answer instanceof Error) throw answer;
    return answer;
  });
  vi.stubGlobal("fetch", fetchFn);
  return fetchFn;
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("mapLocations", () => {
  it("keeps one place per host and leaves out hosts without one", async () => {
    const { mapLocations } = await freshModule();
    const places = mapLocations({ status: "success", data: rows });
    expect([...places.keys()]).toEqual(["192.0.2.1", "192.0.2.2", "192.0.2.6"]);
    expect(places.get("192.0.2.1")).toEqual({
      lat: 50.1109,
      lon: 8.68213,
      country: "Germany",
      countryCode: "DE",
      region: "Hesse",
      org: "Example Hosting GmbH",
      asn: "AS64496",
      hosting: true,
    });
    expect(places.get("192.0.2.2")).toMatchObject({
      region: "HE",
      org: "Example Cloud, block 12",
      asn: null,
      hosting: null,
    });
    expect(places.get("192.0.2.6")).toMatchObject({ country: "Unknown", countryCode: "", region: null, org: null });
    expect(() => mapLocations({ status: "error" })).toThrow(expect.objectContaining({ kind: "invalid" }));
  });
});

describe("loadLocations", () => {
  const good = () => Response.json({ data: rows });

  async function finish(request: Promise<Locations>): Promise<Locations> {
    await vi.advanceTimersByTimeAsync(5_000);
    return request;
  }

  it("asks once in ten minutes", async () => {
    const { loadLocations } = await freshModule();
    const fetchFn = serve(good(), good());
    const [a, b] = await Promise.all([loadLocations(chain), loadLocations(chain)]);
    expect(a.size).toBe(3);
    expect(b).toBe(a);
    await loadLocations(chain);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn.mock.calls[0]![0]).toBe("https://stats.runonflux.io/fluxinfo?projection=ip,geolocation");
    vi.advanceTimersByTime(10 * 60_000);
    await loadLocations(chain);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("is empty when there is no answer, and keeps the last good one", async () => {
    const { loadLocations } = await freshModule();
    serve();
    expect((await finish(loadLocations(chain))).size).toBe(0);
    serve(good());
    expect((await finish(loadLocations(chain))).size).toBe(3);
    vi.advanceTimersByTime(10 * 60_000);
    serve(new Response("<html>", { status: 200 }));
    expect((await finish(loadLocations(chain))).size).toBe(3);
  });

  it("passes a cancellation on", async () => {
    const { loadLocations } = await freshModule();
    serve(good());
    const controller = new AbortController();
    controller.abort();
    await expect(loadLocations(chain, controller.signal)).rejects.toBe(controller.signal.reason);
  });

  it("asks a source that knows its own places", async () => {
    const { loadLocations } = await freshModule();
    const fetchFn = serve();
    const places: Locations = new Map();
    const located = { locations: vi.fn(async () => places) } as unknown as ChainSource;
    expect(await loadLocations(located)).toBe(places);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
