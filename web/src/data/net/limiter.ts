/** Bounds how many requests run at once against one host. Waiters are served in order. */

export type Release = () => void;

export class Limiter {
  private running = 0;
  private readonly waiting: ((release: Release) => void)[] = [];

  constructor(readonly max: number) {}

  tryAcquire(): Release | null {
    if (this.running >= this.max) return null;
    this.running++;
    return this.slot();
  }

  /** Queues for a slot. The returned function leaves the queue again. */
  enqueue(grant: (release: Release) => void): () => void {
    this.waiting.push(grant);
    return () => {
      const at = this.waiting.indexOf(grant);
      if (at >= 0) this.waiting.splice(at, 1);
    };
  }

  private slot(): Release {
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      const next = this.waiting.shift();
      if (next) next(this.slot());
      else this.running--;
    };
  }
}

/** Takes the first free slot of several hosts, in order of preference when more than one is free. */
export function acquireAny(
  limiters: readonly Limiter[],
  signal?: AbortSignal,
): Promise<{ index: number; release: Release }> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  for (const [index, limiter] of limiters.entries()) {
    const release = limiter.tryAcquire();
    if (release) return Promise.resolve({ index, release });
  }
  return new Promise((resolve, reject) => {
    const leave: (() => void)[] = [];
    const settle = () => {
      for (const leaveQueue of leave) leaveQueue();
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      settle();
      reject(signal?.reason);
    };
    for (const [index, limiter] of limiters.entries()) {
      leave.push(
        limiter.enqueue((release) => {
          settle();
          resolve({ index, release });
        }),
      );
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
