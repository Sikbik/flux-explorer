import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LiveEvent } from "@/data/contract";
import { loadLocations } from "./geo";
import { askNode, createSource, nodeBehind, resolveSourceId, saveSourceId } from "./index";

class Storage {
  private readonly items = new Map<string, string>();
  getItem = (key: string) => this.items.get(key) ?? null;
  setItem = (key: string, value: string) => void this.items.set(key, value);
  removeItem = (key: string) => void this.items.delete(key);
  get size() {
    return this.items.size;
  }
}

let probe: ReturnType<typeof vi.fn>;

function visit(search: string) {
  vi.stubGlobal("location", { search });
}

beforeEach(() => {
  probe = vi.fn(async () => new Response("<!doctype html>", { status: 200 }));
  vi.stubGlobal("fetch", probe);
  vi.stubGlobal("sessionStorage", new Storage());
  vi.stubGlobal("localStorage", new Storage());
  visit("");
});
afterEach(() => vi.unstubAllGlobals());

describe("resolveSourceId", () => {
  it("uses the daemon when its API answers, and the public APIs otherwise", async () => {
    expect(await resolveSourceId()).toBe("public");
    expect(probe.mock.calls[0]![0]).toBe("/api/v1/status");
    probe.mockResolvedValueOnce(Response.json({ height: 5, hash: "ab" }));
    expect(await resolveSourceId()).toBe("rattle");
    probe.mockResolvedValueOnce(Response.json({ height: 5, hash: "ab" }, { status: 503 }));
    expect(await resolveSourceId()).toBe("public");
    probe.mockRejectedValueOnce(new TypeError("network"));
    expect(await resolveSourceId()).toBe("public");
  });

  it("lets the public APIs stand in until the daemon has caught up and has its index", async () => {
    const daemon = (status: object) =>
      probe.mockResolvedValueOnce(Response.json({ height: 5, hash: "ab", headers: 9, ...status }));
    daemon({ synced: false, index: { height: 0, ready: false } });
    expect(await resolveSourceId()).toBe("public");
    expect(nodeBehind()).toEqual({ ready: false, synced: false, height: 5, headers: 9 });
    daemon({ synced: true, index: { height: 3, ready: false } });
    expect(await resolveSourceId()).toBe("public");
    expect(nodeBehind()).toMatchObject({ ready: false, synced: true });
    daemon({ synced: true, index: { height: 9, ready: true } });
    expect(await askNode()).toMatchObject({ ready: true });
    daemon({ synced: true, index: { height: 9, ready: true } });
    expect(await resolveSourceId()).toBe("rattle");
    expect(nodeBehind()).toBe(null);
    // One with its index was synced before. It may lack a few blocks after a restart, but not many.
    daemon({ synced: false, index: { height: 5, ready: true } });
    expect(await resolveSourceId()).toBe("rattle");
    daemon({ synced: false, headers: 500, index: { height: 5, ready: true } });
    expect(await resolveSourceId()).toBe("public");
    expect(nodeBehind()).toMatchObject({ ready: false, synced: false });
    // A daemon that makes no index has nothing left to wait for.
    daemon({ synced: true });
    expect(await resolveSourceId()).toBe("rattle");
    // Whoever asks for the daemon gets it at any time.
    visit("?source=rattle");
    daemon({ synced: false });
    expect(await resolveSourceId()).toBe("rattle");
    expect(nodeBehind()).toBe(null);
  });

  it("obeys the address, and keeps to it while the tab is open", async () => {
    visit("?source=demo&speed=5");
    expect(await resolveSourceId()).toBe("demo");
    visit("");
    expect(await resolveSourceId()).toBe("demo");
    // It is not a lasting choice.
    vi.stubGlobal("sessionStorage", new Storage());
    expect(await resolveSourceId()).toBe("public");
  });

  it("remembers a choice until it is taken back", async () => {
    saveSourceId("demo");
    expect(await resolveSourceId()).toBe("demo");
    visit("?source=public");
    expect(await resolveSourceId()).toBe("public");
    visit("");
    expect(probe).not.toHaveBeenCalled();
    // Even when it does not answer right now
    saveSourceId("rattle");
    expect(await resolveSourceId()).toBe("rattle");
    saveSourceId(null);
    expect(await resolveSourceId()).toBe("public");
  });

  it("ignores names it does not know", async () => {
    visit("?source=constructor");
    expect(await resolveSourceId()).toBe("public");
    localStorage.setItem("flux-explorer:source", "elsewhere");
    expect(await resolveSourceId()).toBe("public");
  });

  it("works where nothing can be stored", async () => {
    const closed = {
      getItem: () => {
        throw new Error("denied");
      },
    };
    vi.stubGlobal("sessionStorage", closed);
    vi.stubGlobal("localStorage", closed);
    visit("?source=demo");
    expect(await resolveSourceId()).toBe("demo");
    visit("");
    expect(await resolveSourceId()).toBe("public");
    expect(() => saveSourceId("demo")).not.toThrow();
  });
});

describe("createSource", () => {
  it("knows name and capabilities before any code is loaded", () => {
    expect(createSource("rattle")).toMatchObject({ id: "rattle", label: "fluxd-rattle" });
    expect(createSource("rattle").capabilities).toMatchObject({ richList: false, headers: true });
    expect(createSource("public")).toMatchObject({ id: "public", label: "Public Flux APIs" });
    expect(createSource("public").capabilities.nodeHistory).toBe(false);
    expect(createSource("demo")).toMatchObject({ id: "demo", label: "Simulation" });
    const { graph, ...rest } = createSource("demo").capabilities;
    expect([graph, ...new Set(Object.values(rest))]).toEqual([false, true]);
  });

  it("knows from the start whether fluxd-rattle has its index, and notices when it gets one", async () => {
    const answer = (index?: object) =>
      Response.json({
        network: "main",
        height: 5,
        hash: "ab".repeat(32),
        time: 1,
        headers: 5,
        synced: true,
        supply: { transparent: "1", sprout: "0", sapling: "0" },
        nodes: { cumulus: 0, nimbus: 0, stratus: 0 },
        nextPayees: {},
        version: "0.1.0",
        ...(index && { index }),
      });
    visit("?source=rattle");
    probe.mockResolvedValueOnce(answer({ height: 5, ready: true }));
    expect(await resolveSourceId()).toBe("rattle");
    expect(createSource("rattle").capabilities.richList).toBe(true);

    probe.mockResolvedValueOnce(answer({ height: 3, ready: false }));
    expect(await resolveSourceId()).toBe("rattle");
    const source = createSource("rattle");
    expect(source.capabilities.richList).toBe(false);
    probe.mockResolvedValueOnce(answer({ height: 5, ready: true }));
    await source.status();
    expect(source.capabilities.richList).toBe(true);
  });

  it("answers like the source itself, with places for the simulated nodes", async () => {
    const source = createSource("demo");
    const { nodes } = await source.nodes();
    const places = await loadLocations(source);
    expect(places.get(nodes[0]!.ip.split(":")[0]!)).toMatchObject({ country: expect.any(String) });
    const events: LiveEvent[] = [];
    const stop = source.subscribe((event) => events.push(event));
    await vi.waitFor(() => expect(events.some((event) => event.type === "block")).toBe(true));
    stop();
    // Leaving before the code has arrived is fine, too.
    const late = vi.fn();
    createSource("demo").subscribe(late)();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(late).not.toHaveBeenCalled();
    expect(probe).not.toHaveBeenCalled();
  });
});
