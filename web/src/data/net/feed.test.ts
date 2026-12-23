import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LiveEvent } from "@/data/contract";
import { type BlockEvent, type FeedBlock, type FeedDriver, LiveFeed, type PushSink } from "./feed";

const START = Date.UTC(2026, 0, 1);

/** A chain on a server: "a7" is block 7 of branch a. */
class Server implements FeedDriver {
  chain: string[] = [];
  online = true;
  pushes = true;
  sink: PushSink | null = null;
  connections = 0;
  loads: string[] = [];
  knowsParents = true;

  constructor(top: number) {
    for (let height = 0; height <= top; height++) this.chain.push(`a${height}`);
  }

  block(hash: string): FeedBlock {
    const height = Number(hash.slice(1));
    const at = this.chain.indexOf(hash);
    const time = START / 1000 + height * 30;
    const block = { height, hash, time } as BlockEvent["block"];
    return {
      event: { type: "block", block, confirms: [], starts: [] },
      previousHash: this.knowsParents ? (this.chain[at - 1] ?? null) : null,
    };
  }

  connect(sink: PushSink) {
    this.connections++;
    if (!this.pushes) {
      sink.close();
      return () => {};
    }
    this.sink = sink;
    queueMicrotask(() => sink.open());
    return () => {
      if (this.sink === sink) this.sink = null;
    };
  }

  async tip() {
    if (!this.online) throw new Error("offline");
    const hash = this.chain.at(-1)!;
    return { height: this.chain.length - 1, hash };
  }

  async load(id: string | number) {
    if (!this.online) throw new Error("offline");
    const hash = typeof id === "number" ? this.chain[id]! : id;
    this.loads.push(hash);
    return this.block(hash);
  }

  add(branch = "a", tell = true) {
    const hash = `${branch}${this.chain.length}`;
    this.chain.push(hash);
    if (tell) this.sink?.block(hash);
    return hash;
  }

  /** Replaces the last `depth` blocks with a longer branch. */
  reorganise(depth: number, branch: string) {
    this.chain.length -= depth;
    for (let i = 0; i < depth; i++) this.add(branch, false);
    this.add(branch);
  }
}

const words = (events: LiveEvent[]) =>
  events.map((event) => {
    if (event.type === "block") return event.block.hash;
    if (event.type === "reorg") return `reorg ${event.from}>${event.to}`;
    return event.state;
  });

function follow(server: Server) {
  const feed = new LiveFeed(server);
  const events: LiveEvent[] = [];
  const stop = feed.subscribe((event) => events.push(event));
  return { feed, events, stop, seen: () => words(events) };
}

const settle = () => vi.advanceTimersByTimeAsync(1);

beforeEach(() => vi.useFakeTimers({ now: START + 100 * 30_000 }));
afterEach(() => vi.useRealTimers());

describe("LiveFeed", () => {
  it("starts with the newest block and then delivers each one", async () => {
    const server = new Server(100);
    const { feed, seen } = follow(server);
    await settle();
    expect(seen()).toEqual(["connecting", "live", "a100"]);
    server.add();
    server.add();
    await settle();
    expect(seen().slice(3)).toEqual(["a101", "a102"]);
    expect(feed.tip).toEqual({ height: 102, hash: "a102" });
    // The same news twice is no news.
    server.sink!.block("a102");
    server.sink!.block("a101");
    await settle();
    expect(seen()).toHaveLength(5);
  });

  it("uses what the channel delivers instead of asking for it", async () => {
    const server = new Server(100);
    const { seen } = follow(server);
    await settle();
    server.loads = [];
    const hash = server.add("a", false);
    server.sink!.block(hash, server.block(hash));
    await settle();
    expect(seen().at(-1)).toBe("a101");
    expect(server.loads).toEqual([]);
  });

  it.each([true, false])("fills short gaps (driver knows parents: %s)", async (knowsParents) => {
    const server = new Server(100);
    server.knowsParents = knowsParents;
    const { seen } = follow(server);
    await settle();
    for (let i = 0; i < 4; i++) server.add("a", false);
    server.add();
    await settle();
    expect(seen().slice(3)).toEqual(["a101", "a102", "a103", "a104", "a105"]);
  });

  it("does not replay a long absence, only its end", async () => {
    const server = new Server(100);
    const { seen } = follow(server);
    await settle();
    for (let i = 0; i < 50; i++) server.add("a", false);
    server.add();
    await settle();
    expect(seen().slice(3)).toEqual(Array.from({ length: 12 }, (_, i) => `a${140 + i}`));
  });

  it("announces a reorganisation and delivers the new branch", async () => {
    const server = new Server(100);
    const { seen } = follow(server);
    await settle();
    server.add();
    server.add();
    await settle();
    server.reorganise(2, "b");
    await settle();
    expect(seen().slice(3)).toEqual(["a101", "a102", "reorg 102>100", "b101", "b102", "b103"]);
  });

  it("tells its driver that the chain moved before anyone else hears of it", async () => {
    const server = new Server(100);
    const order: string[] = [];
    const driver: FeedDriver = {
      connect: (sink) => server.connect(sink),
      tip: () => server.tip(),
      load: (id) => server.load(id),
      moved: () => order.push("moved"),
    };
    new LiveFeed(driver).subscribe((event) => order.push(...words([event])));
    await settle();
    server.add();
    await settle();
    server.reorganise(1, "b");
    await settle();
    expect(order).toEqual([
      ...["connecting", "live", "moved", "a100", "moved", "a101"],
      ...["moved", "reorg 101>100", "moved", "b101", "moved", "b102"],
    ]);
  });

  it("takes the channel's word for a reorganisation", async () => {
    const server = new Server(100);
    server.knowsParents = false;
    const { seen } = follow(server);
    await settle();
    server.add();
    server.add();
    await settle();
    server.sink!.reorg(102, 101);
    server.chain.length = 102;
    server.add("b");
    await settle();
    expect(seen().slice(5)).toEqual(["reorg 102>101", "b102"]);
  });

  it("polls while the channel is down and returns to it", async () => {
    const server = new Server(100);
    server.pushes = false;
    const { seen } = follow(server);
    await settle();
    expect(seen()).toEqual(["connecting", "a100", "polling"]);
    server.add();
    await vi.advanceTimersByTimeAsync(35_000);
    expect(seen().at(-1)).toBe("a101");
    const attempts = server.connections;
    expect(attempts).toBeGreaterThan(1);
    // The pauses between attempts grow.
    expect(attempts).toBeLessThan(8);
    server.pushes = true;
    await vi.advanceTimersByTimeAsync(80_000);
    expect(seen().at(-1)).toBe("live");
  });

  it("says when nothing can be reached, and recovers", async () => {
    const server = new Server(100);
    server.pushes = false;
    server.online = false;
    const { feed, seen } = follow(server);
    await settle();
    expect(seen()).toEqual(["connecting", "offline"]);
    expect(feed.tip).toBeNull();
    server.online = true;
    server.pushes = true;
    await vi.advanceTimersByTimeAsync(70_000);
    expect(seen()).toContain("a100");
    expect(seen()).toContain("live");
  });

  it("does not call an open channel live while the chain behind it does not answer", async () => {
    const server = new Server(100);
    server.online = false;
    const { seen, stop } = follow(server);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(seen()).toEqual(["connecting", "offline"]);
    server.online = true;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(seen().slice(2)).toEqual(["live", "a100"]);
    stop();
  });

  it("notices a channel that has gone quiet", async () => {
    const server = new Server(100);
    const { seen } = follow(server);
    await settle();
    // The connection stays open but tells us nothing.
    server.add("a", false);
    server.add("a", false);
    await vi.advanceTimersByTimeAsync(105_000);
    expect(seen()).toContain("a102");
    expect(server.connections).toBe(2);
    expect(seen().at(-1)).toBe("live");
  });

  it("shares one connection and ends it with the last listener", async () => {
    const server = new Server(100);
    const { feed, stop } = follow(server);
    await settle();
    const late: LiveEvent[] = [];
    const leave = feed.subscribe((event) => late.push(event));
    expect(words(late)).toEqual(["live", "a100"]);
    stop();
    server.add();
    await settle();
    expect(words(late)).toEqual(["live", "a100", "a101"]);
    leave();
    leave();
    // A view that opens right after another one closed finds the connection still there.
    const back = feed.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(5_000);
    expect([server.connections, server.sink === null]).toEqual([1, false]);
    back();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(server.sink).toBeNull();
    expect(feed.tip).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not let one broken listener stop the others", async () => {
    const server = new Server(100);
    const feed = new LiveFeed(server);
    const errors: unknown[] = [];
    const original = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number) =>
      original(() => {
        try {
          run();
        } catch (error) {
          errors.push(error);
        }
      }, ms)) as typeof setTimeout);
    feed.subscribe(() => {
      throw new Error("broken view");
    });
    const seen: LiveEvent[] = [];
    feed.subscribe((event) => seen.push(event));
    await settle();
    expect(words(seen)).toContain("a100");
    expect(errors.length).toBeGreaterThan(0);
    vi.restoreAllMocks();
  });
});
