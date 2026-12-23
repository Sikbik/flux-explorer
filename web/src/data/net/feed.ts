/**
 * Live blocks for any source. A driver supplies a push channel (a websocket or Server-Sent Events)
 * and plain requests; the feed turns them into an ordered stream:
 *
 * - every block once, in order, with short gaps filled in after a reconnect;
 * - a reorganisation as `reorg` followed by the blocks of the new branch;
 * - polling while the push channel is down, and reconnecting with growing pauses;
 * - `live` only once the channel is up and the chain behind it answers, since a server may accept the
 *   channel while it cannot reach its node;
 * - nothing while the page has been in the background for a while.
 *
 * The first event after subscribing is the current tip, so a view that loaded its first blocks a
 * moment earlier has no hole.
 */
import type { Hash, Height, LiveEvent } from "@/data/contract";
import { pause } from "./time";

export type BlockEvent = Extract<LiveEvent, { type: "block" }>;
type ConnectionState = Extract<LiveEvent, { type: "connection" }>["state"];

export interface FeedBlock {
  event: BlockEvent;
  /** null when the driver does not know it; then only heights are checked */
  previousHash: Hash | null;
}

export interface PushSink {
  /** the channel is up */
  open(): void;
  /** there is a new best block; `content` when the channel delivers it along */
  block(hash: Hash, content?: FeedBlock): void;
  /** blocks above `to` were replaced */
  reorg(from: Height, to: Height): void;
  /** the channel is down for good; the feed opens another */
  close(): void;
}

export interface FeedDriver {
  connect(sink: PushSink): () => void;
  tip(signal: AbortSignal): Promise<{ height: Height; hash: Hash }>;
  load(id: Hash | Height, signal: AbortSignal): Promise<FeedBlock>;
  /** the chain moved: called before the listeners hear of it, since they may ask for what is new at once */
  moved?(): void;
}

/** Missing blocks to fill in after an interruption. Beyond that only the newest are delivered. */
const MAX_GAP = 12;
const MAX_REORG = 100;
const POLL_MS = 5_000;
const BLOCK_MS = 30_000;
/** No block for this long: ask whether the push channel is still telling us everything. */
const SILENCE_MS = 100_000;
const CONNECT_TIMEOUT_MS = 10_000;
const HIDDEN_MS = 120_000;
const LINGER_MS = 1_000;

export class LiveFeed {
  private readonly listeners = new Set<(event: LiveEvent) => void>();
  private state: ConnectionState = "connecting";
  private last: { height: Height; hash: Hash } | null = null;
  private latest: BlockEvent | null = null;
  /** hashes delivered, to find where a new branch leaves the old one */
  private readonly trail = new Map<Height, Hash>();

  private session: AbortController | null = null;
  private work: Promise<void> = Promise.resolve();
  private closePush: (() => void) | null = null;
  private failures = 0;
  private suspended = false;
  /** the push channel is open, which alone does not make the feed live */
  private channelUp = false;

  private pollTimer: ReturnType<typeof setTimeout> | undefined;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private silenceTimer: ReturnType<typeof setTimeout> | undefined;
  private hiddenTimer: ReturnType<typeof setTimeout> | undefined;
  private lingerTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly driver: FeedDriver) {}

  /** The newest block delivered, while the feed is running. */
  get tip(): { height: Height; hash: Hash } | null {
    return this.session && !this.suspended && this.state !== "offline" ? this.last : null;
  }

  subscribe(listener: (event: LiveEvent) => void): () => void {
    // The same function may subscribe twice; each subscription ends on its own.
    const entry = (event: LiveEvent) => listener(event);
    this.listeners.add(entry);
    clearTimeout(this.lingerTimer);
    if (this.session) {
      entry({ type: "connection", state: this.state });
      if (this.latest) entry(this.latest);
    } else {
      this.start();
    }
    return () => {
      if (!this.listeners.delete(entry) || this.listeners.size > 0) return;
      // Views come and go together; do not drop the connection for a moment without listeners.
      this.lingerTimer = setTimeout(() => {
        if (this.listeners.size === 0) this.stop();
      }, LINGER_MS);
    };
  }

  private start(): void {
    this.session = new AbortController();
    this.suspended = false;
    this.failures = 0;
    this.state = "connecting";
    this.emit({ type: "connection", state: "connecting" });
    this.watchPage(true);
    this.open();
    this.check();
  }

  private stop(): void {
    this.watchPage(false);
    this.halt();
    this.session = null;
    this.last = null;
    this.latest = null;
    this.trail.clear();
  }

  /** Closes the channel and every timer, but remembers where the chain was. */
  private halt(): void {
    this.channelUp = false;
    this.session?.abort();
    this.closePush?.();
    this.closePush = null;
    clearTimeout(this.pollTimer);
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.silenceTimer);
    clearTimeout(this.hiddenTimer);
  }

  // Push channel

  private open(): void {
    let done = false;
    let up = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      disconnect?.();
      this.closePush = null;
      this.lost();
    };
    const timer = setTimeout(() => !up && finish(), CONNECT_TIMEOUT_MS);
    let disconnect: (() => void) | undefined;
    this.closePush = () => {
      done = true;
      this.channelUp = false;
      clearTimeout(timer);
      disconnect?.();
    };
    disconnect = this.driver.connect({
      open: () => {
        if (done || up) return;
        up = true;
        clearTimeout(timer);
        this.channelUp = true;
        this.listenForSilence();
        // Asking the chain makes the feed live if it answers; if not, poll until it does.
        void this.check().then((reached) => {
          if (!reached && !done) this.poll(0);
        });
      },
      block: (hash, content) => {
        if (done) return;
        this.live();
        this.listenForSilence();
        this.enqueue((signal) => this.advance(hash, signal, content));
      },
      reorg: (from, to) => {
        if (done) return;
        this.enqueue(async () => this.rollBack(from, to));
      },
      close: finish,
    });
    // The driver may have failed before it returned.
    if (done) disconnect();
  }

  /** The chain has answered or spoken: if the channel is up as well, the feed is live. */
  private live(): void {
    if (!this.channelUp) return;
    clearTimeout(this.pollTimer);
    this.failures = 0;
    this.setState("live");
  }

  private lost(): void {
    this.channelUp = false;
    if (!this.session || this.session.signal.aborted) return;
    clearTimeout(this.silenceTimer);
    this.failures++;
    const wait = Math.min(60_000, 1_000 * 2 ** Math.min(this.failures - 1, 6)) * (0.75 + Math.random() / 2);
    this.reconnectTimer = setTimeout(() => this.open(), wait);
    if (this.state === "live") this.setState("connecting");
    this.poll(0);
  }

  private listenForSilence(): void {
    clearTimeout(this.silenceTimer);
    this.silenceTimer = setTimeout(async () => {
      const before = this.last?.hash;
      const reached = await this.check();
      if (!this.session || this.session.signal.aborted) return;
      if (reached && this.last?.hash === before) {
        this.listenForSilence();
        return;
      }
      // There are blocks the channel did not tell us about, or the network is gone.
      this.closePush?.();
      this.closePush = null;
      this.lost();
    }, SILENCE_MS);
  }

  // Polling

  private poll(wait: number): void {
    clearTimeout(this.pollTimer);
    this.pollTimer = setTimeout(async () => {
      const reached = await this.check();
      if (!this.session || this.session.signal.aborted || this.state === "live") return;
      this.setState(reached ? "polling" : "offline");
      // Blocks come every 30 s, so sleep until the next one is due and only then ask often.
      const due = (this.latest?.block.time ?? 0) * 1000 + BLOCK_MS - Date.now();
      this.poll(reached ? Math.min(BLOCK_MS, Math.max(POLL_MS, due + 1_500)) : POLL_MS * 3);
    }, wait);
  }

  /** Looks for a newer block. Resolves to whether the server could be asked. */
  private check(): Promise<boolean> {
    let reached = false;
    return this.enqueue(async (signal) => {
      const tip = await this.driver.tip(signal);
      reached = true;
      this.live();
      if (tip.hash === this.last?.hash || (this.last && tip.height < this.last.height)) return;
      await this.advance(tip.hash, signal);
    }).then(() => reached);
  }

  // Order

  /** Runs one step at a time, so blocks cannot overtake each other. Failures are retried by later events. */
  private enqueue(step: (signal: AbortSignal) => Promise<void>): Promise<void> {
    const session = this.session;
    if (!session) return Promise.resolve();
    this.work = this.work.then(async () => {
      if (session.signal.aborted) return;
      try {
        await step(session.signal);
      } catch {
        // The next block or the next poll fills the gap.
      }
    });
    return this.work;
  }

  private async load(id: Hash, signal: AbortSignal): Promise<FeedBlock> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.driver.load(id, signal);
      } catch (error) {
        // Servers behind one name are not always in step; the block may be a second away.
        if (signal.aborted || attempt >= 3) throw error;
        await pause(700 * (attempt + 1), signal);
      }
    }
  }

  private async advance(hash: Hash, signal: AbortSignal, content?: FeedBlock): Promise<void> {
    if (hash === this.last?.hash) return;
    const branch = [content ?? (await this.load(hash, signal))];
    const height = () => branch[0]!.event.block.height;
    if (this.trail.get(height()) === hash) return;
    const parent = () => branch[0]!.previousHash;

    if (this.last) {
      // Walk back to a block already delivered.
      while (branch.length < (height() > this.last.height + 1 ? MAX_GAP : MAX_REORG)) {
        const known = this.trail.get(height() - 1);
        if (known !== undefined && (parent() === null || parent() === known)) break;
        const previous = parent();
        if (previous !== null) branch.unshift(await this.load(previous, signal));
        else if (height() > this.last.height + 1) branch.unshift(await this.driver.load(height() - 1, signal));
        else break;
      }
      if (height() <= this.last.height) this.rollBack(this.last.height, height() - 1);
    }

    for (const block of branch) {
      if (signal.aborted) return;
      this.deliver(block);
    }
  }

  private rollBack(from: Height, to: Height): void {
    for (const height of [...this.trail.keys()]) if (height > to) this.trail.delete(height);
    if (!this.last || this.last.height <= to) return;
    this.last = { height: to, hash: this.trail.get(to) ?? "" };
    this.latest = null;
    this.emit({ type: "reorg", from, to });
  }

  private deliver({ event }: FeedBlock): void {
    const { height, hash } = event.block;
    this.last = { height, hash };
    this.latest = event;
    this.trail.set(height, hash);
    this.trail.delete(height - MAX_REORG * 2);
    this.emit(event);
  }

  private setState(state: ConnectionState): void {
    if (this.state === state) return;
    this.state = state;
    this.emit({ type: "connection", state });
  }

  private emit(event: LiveEvent): void {
    if (event.type !== "connection") this.driver.moved?.();
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch (error) {
        // A broken view must not stop the others, but the mistake has to show up somewhere.
        setTimeout(() => {
          throw error;
        });
      }
    }
  }

  // Page visibility and network changes

  private watchPage(on: boolean): void {
    if (typeof document === "undefined" || typeof window === "undefined") return;
    const change = on ? "addEventListener" : "removeEventListener";
    document[change]("visibilitychange", this.onVisibility);
    window[change]("online", this.onOnline);
  }

  private readonly onVisibility = () => {
    clearTimeout(this.hiddenTimer);
    if (document.visibilityState === "hidden") {
      this.hiddenTimer = setTimeout(() => {
        this.suspended = true;
        this.halt();
      }, HIDDEN_MS);
    } else if (this.suspended) {
      this.resume();
    }
  };

  private readonly onOnline = () => {
    if (this.state !== "live") this.resume();
  };

  private resume(): void {
    this.halt();
    this.session = new AbortController();
    this.suspended = false;
    this.failures = 0;
    this.setState("connecting");
    this.open();
    this.check();
  }
}
