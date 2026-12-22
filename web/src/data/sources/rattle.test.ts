import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Block, ChainSource, LiveEvent, SourceError } from "@/data/contract";
import { DemoSource } from "./demo";
import { errorOf, RattleSource } from "./rattle";
import { nodesIn, summaryOf } from "./summary";

const START = Date.UTC(2026, 2, 1) / 1000;

/** Answers in the daemon's format. The simulation makes them, as it speaks the same contract. */
const demo = new DemoSource({
  start: START,
  nodes: { cumulus: 30, nimbus: 20, stratus: 20 },
  operators: 12,
  holders: 200,
  now: () => (START + 4 * 86_400) * 1000,
});
const { height: tip } = await demo.status();
const { nodes } = await demo.nodes();
const block = await demo.block(tip - 40);

type Handler = (path: string) => unknown | Promise<unknown>;

/** The daemon's API: `handler` returns a value to send as JSON, or a Response. */
function serve(handler: Handler) {
  const requests: string[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    init?.signal?.throwIfAborted();
    requests.push(url);
    const answer = await handler(url.replace(/^\/api\/v1/, ""));
    return answer instanceof Response ? answer : Response.json(answer);
  }) as typeof fetch;
  return { requests, source: new RattleSource({ fetch: fetchFn, eventSource: refuse }) };
}

const refuse = () => {
  throw new Error("no event stream in this test");
};

const problem = (status: number, code: string, message = "Because.") =>
  Response.json({ error: { code, message } }, { status });

describe("requests", () => {
  const collateral = nodes[3]!.collateral;
  const address = nodes[3]!.address!;
  const { txid } = block.txs.at(-1)!;
  const range = { from: "2026-03-01", to: "2026-03-05" };

  // What the interface asks for, the path it becomes, and the answer.
  const cases: [string, (source: ChainSource) => Promise<unknown>, string][] = [
    ["status", (s) => s.status(), "/status"],
    ["newest blocks", (s) => s.blocks({ limit: 40 }), "/blocks?limit=40"],
    ["older blocks", (s) => s.blocks({ before: tip - 10, limit: 25 }), `/blocks?limit=25&before=${tip - 10}`],
    ["a block by height", (s) => s.block(tip - 40), `/blocks/${tip - 40}`],
    ["a block by hash", (s) => s.block(block.hash), `/blocks/${block.hash}`],
    ["a transaction", (s) => s.tx(txid), `/tx/${txid}`],
    ["an address", (s) => s.address(address), `/address/${address}`],
    ["a history", (s) => s.addressTxs(address, { limit: 25 }), `/address/${address}/txs?limit=25`],
    [
      "the next page of a history",
      (s) => s.addressTxs(address, { cursor: `${tip - 100}.0`, limit: 5 }),
      `/address/${address}/txs?limit=5&cursor=${tip - 100}.0`,
    ],
    ["unspent outputs", (s) => s.addressUtxos(address, { limit: 50 }), `/address/${address}/utxos?limit=50`],
    ["nodes", (s) => s.nodes(), "/nodes"],
    ["a node", (s) => s.nodeHistory(collateral), `/nodes/${encodeURIComponent(collateral)}`],
    ["the rich list", (s) => s.richList({ limit: 100 }), "/richlist?limit=100"],
    ["the distribution", (s) => s.distribution(), "/distribution"],
    ["days", (s) => s.dailyStats(range), "/stats/daily?from=2026-03-01&to=2026-03-05"],
    ["producers", (s) => s.producerStats(500), "/stats/producers?blocks=500"],
    ["a search", (s) => s.search("192.0.2.1"), "/search?q=192.0.2.1"],
  ];

  it.each(cases)("passes %s through as the daemon sends it", async (_, ask, path) => {
    const answer = await ask(demo);
    const { source, requests } = serve(() => answer);
    expect(await ask(source)).toEqual(answer);
    expect(requests).toEqual([`/api/v1${path}`]);
  });

  it("accepts what the daemon adds and what it cannot know", async () => {
    const status = await demo.status();
    const extended = { ...status, index: { height: tip, ready: false }, mempool: 3 };
    expect(await serve(() => extended).source.status()).toEqual(extended);
    const old = { ...block, producerPubKey: null, producer: null, fees: null };
    expect(await serve(() => old).source.block(1)).toEqual(old);
    // A short page that is not the last one
    const page = { items: [], next: "123" };
    expect(await serve(() => page).source.addressTxs(address, {})).toEqual(page);
  });

  it("accepts funds and scripts without an address", async () => {
    const mint = { role: "fund", address: null, value: "2200000000000000" } as const;
    const old = { ...block, payouts: [mint] };
    expect((await serve(() => old).source.block(1)).payouts).toEqual([mint]);
    const registry = { height: tip, nodes: [{ ...nodes[0]!, address: null }] };
    expect(await serve(() => registry).source.nodes()).toEqual(registry);
  });

  it("asks for an answer again only when there is a new one", async () => {
    vi.useFakeTimers();
    const registry = await demo.nodes();
    let version = 1;
    const seen: (string | undefined)[] = [];
    const fetchFn = (async (_url: string, init: RequestInit) => {
      const known = (init.headers as Record<string, string>)["if-none-match"];
      seen.push(known);
      const etag = `"v${version}"`;
      return known === etag
        ? new Response(null, { status: 304 })
        : Response.json({ ...registry, height: version }, { headers: { etag } });
    }) as typeof fetch;
    const source = new RattleSource({ fetch: fetchFn, eventSource: refuse });
    const first = await source.nodes();
    vi.advanceTimersByTime(5_000);
    // The very same object, so nothing is parsed or compared again.
    expect(await source.nodes()).toBe(first);
    version = 2;
    vi.advanceTimersByTime(5_000);
    expect((await source.nodes()).height).toBe(2);
    expect(seen).toEqual([undefined, '"v1"', '"v1"']);
    vi.useRealTimers();
  });

  it("counts the confirmations of an older copy up to the block it knows of", async () => {
    const status = await demo.status();
    const copy = { ...block, confirmations: 3 };
    const { source } = serve((path) => (path === "/status" ? status : copy));
    expect((await source.block(block.height)).confirmations).toBe(3);
    await source.status();
    expect((await source.block(block.height)).confirmations).toBe(41);
  });

  it("claims only what the daemon can do at the moment", async () => {
    let index: object | undefined;
    const status = await demo.status();
    vi.useFakeTimers();
    const { source } = serve(() => ({ ...status, ...(index && { index }) }));
    const able = async () => {
      vi.advanceTimersByTime(5_000);
      await source.status();
      const { headers, ...rest } = source.capabilities;
      expect(headers).toBe(true);
      return new Set(Object.values(rest));
    };
    expect(await able()).toEqual(new Set([false]));
    index = { height: 100, ready: false };
    expect(await able()).toEqual(new Set([false]));
    index = { height: tip, ready: true };
    expect(await able()).toEqual(new Set([true]));
    index = undefined;
    expect(await able()).toEqual(new Set([false]));
    vi.useRealTimers();
  });

  it("shares simultaneous requests", async () => {
    const answer = await demo.status();
    const { source, requests } = serve(() => answer);
    await Promise.all([source.status(), source.status(), source.status()]);
    expect(requests).toHaveLength(1);
  });

  it("can be cancelled", async () => {
    const { source } = serve(() => new Promise(() => {}));
    const controller = new AbortController();
    const request = source.status(controller.signal);
    controller.abort();
    await expect(request).rejects.toBe(controller.signal.reason);
  });
});

describe("wrong answers", () => {
  it("are refused with the place that is wrong", async () => {
    const newest = await demo.block(tip);
    const broken = (change: (copy: Block) => void) => {
      const copy = structuredClone(newest);
      change(copy);
      return serve(() => copy).source.block(tip);
    };
    const invalid = (message: string) => expect.objectContaining({ kind: "invalid", message });
    await expect(
      broken((b) => {
        Object.assign(b.payouts[2]!, { value: 315_000_000 });
      }),
    ).rejects.toEqual(
      invalid(
        "Unexpected block from fluxd-rattle: payouts[2].value should be an amount in zatoshis as a string, not number.",
      ),
    );
    await expect(
      broken((b) => {
        Object.assign(b.txs[0]!, { kind: "mint" });
      }),
    ).rejects.toEqual(expect.objectContaining({ kind: "invalid", message: expect.stringContaining("txs[0].kind") }));
    await expect(serve(() => ({})).source.status()).rejects.toMatchObject({ kind: "invalid" });
    const page = new Response("<html></html>", { headers: { "content-type": "text/html" } });
    await expect(serve(() => page).source.status()).rejects.toMatchObject({ kind: "invalid" });
  });
});

describe("errors", () => {
  it.each([
    [404, "not_found", "notFound"],
    [501, "index_disabled", "unsupported"],
    [503, "index_building", "unavailable"],
    [503, "syncing", "unavailable"],
    [503, "busy", "unavailable"],
    [400, "bad_request", "invalid"],
    [429, "busy", "unavailable"],
    [500, "internal", "unavailable"],
  ] as const)("HTTP %i %s is %s", async (status, code, kind) => {
    const { source } = serve(() => problem(status, code));
    vi.useFakeTimers();
    const result = source.richList({}).catch((error: SourceError) => error);
    await vi.advanceTimersByTimeAsync(1_000);
    vi.useRealTimers();
    expect(await result).toMatchObject({ name: "SourceError", kind, message: "Because.", cause: { status, code } });
  });

  it("are explained when the server in between answers with a page of its own", () => {
    expect(errorOf(502, "<html>Bad gateway</html>")).toMatchObject({
      kind: "unavailable",
      message: "fluxd-rattle answered with an error (HTTP 502).",
    });
    expect(errorOf(404, "")).toMatchObject({ kind: "notFound" });
  });
});

describe("live events", () => {
  class FakeStream {
    onopen: (() => void) | null = null;
    onerror: (() => void) | null = null;
    closed = false;
    private readonly listeners = new Map<string, (message: { data: string }) => void>();
    constructor(readonly url: string) {}
    addEventListener(type: string, listener: (message: { data: string }) => void) {
      this.listeners.set(type, listener);
    }
    close() {
      this.closed = true;
    }
    send(type: string, data: unknown) {
      this.listeners.get(type)?.({ data: typeof data === "string" ? data : JSON.stringify(data) });
    }
  }

  const streams: FakeStream[] = [];
  const paths: string[] = [];
  let top = tip - 20;

  async function eventOf(height: number) {
    const full = await demo.block(height);
    return { block: summaryOf(full), confirms: nodesIn(full, "confirm"), starts: nodesIn(full, "start") };
  }

  function follow() {
    const fetchFn = (async (url: string) => {
      paths.push(url);
      const id = url.split("/").at(-1)!;
      if (id === "status") {
        const { height, hash } = await demo.block(top);
        return Response.json({ ...(await demo.status()), height, hash });
      }
      return Response.json(await demo.block(id));
    }) as typeof fetch;
    const source = new RattleSource({
      base: "https://node.example/api/v1",
      fetch: fetchFn,
      eventSource: (url) => {
        const stream = new FakeStream(url);
        streams.push(stream);
        return stream as unknown as EventSource;
      },
    });
    const events: LiveEvent[] = [];
    return { events, stop: source.subscribe((event) => events.push(event)) };
  }
  const heights = (events: LiveEvent[]) => events.flatMap((e) => (e.type === "block" ? [e.block.height] : []));

  beforeEach(() => {
    vi.useFakeTimers();
    streams.length = 0;
    paths.length = 0;
    top = tip - 20;
  });
  afterEach(() => vi.useRealTimers());

  it("come from the event stream, with the gap after a reconnect filled in", async () => {
    const { events, stop } = follow();
    const [stream] = streams;
    expect(stream!.url).toBe("https://node.example/api/v1/events");
    stream!.onopen?.();
    await vi.advanceTimersByTimeAsync(50);
    expect(events).toContainEqual({ type: "connection", state: "live" });
    expect(heights(events)).toEqual([top]);

    const next = await eventOf(top + 1);
    paths.length = 0;
    stream!.send("block", next);
    await vi.advanceTimersByTimeAsync(50);
    expect(events.at(-1)).toEqual({ type: "block", ...next });
    // The event has everything, so nothing else is asked.
    expect(paths).toEqual([]);

    // The stream breaks, two blocks pass, and it comes back.
    stream!.onerror?.();
    expect(stream!.closed).toBe(true);
    top += 3;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(heights(events)).toEqual([top - 3, top - 2, top - 1, top]);
    expect(streams).toHaveLength(2);
    streams[1]!.onopen?.();
    await vi.advanceTimersByTimeAsync(50);
    expect(events.at(-1)).toEqual({ type: "connection", state: "live" });

    streams[1]!.send("reorg", { from: top, to: top - 1 });
    await vi.advanceTimersByTimeAsync(50);
    expect(events.at(-1)).toEqual({ type: "reorg", from: top, to: top - 1 });
    stop();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(streams[1]!.closed).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("say so loudly when their format is wrong", async () => {
    const report = vi.spyOn(console, "error").mockImplementation(() => {});
    const { events, stop } = follow();
    streams[0]!.onopen?.();
    await vi.advanceTimersByTimeAsync(50);
    const count = events.length;
    streams[0]!.send("block", { block: {} });
    streams[0]!.send("block", "not json");
    await vi.advanceTimersByTimeAsync(50);
    expect(events).toHaveLength(count);
    expect(report).toHaveBeenCalledTimes(2);
    expect(report.mock.calls[0]![0]).toMatchObject({ kind: "invalid" });
    report.mockRestore();
    stop();
    await vi.advanceTimersByTimeAsync(2_000);
  });
});
