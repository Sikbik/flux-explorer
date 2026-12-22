/**
 * An in-memory cache that also shares requests in flight: two callers asking for the same thing at
 * the same time cause one request, and it is only cancelled when every caller has given up.
 */
interface Entry {
  value: unknown;
  expires: number;
}

interface Flight {
  promise: Promise<unknown>;
  waiters: number;
  controller: AbortController;
}

export class Memo {
  private readonly entries = new Map<string, Entry>();
  private readonly flights = new Map<string, Flight>();

  /** `capacity` entries are kept, least recently used first out. */
  constructor(private readonly capacity = 256) {}

  peek<T>(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    if (entry.expires <= Date.now()) return undefined;
    this.entries.set(key, entry);
    return entry.value as T;
  }

  put(key: string, value: unknown, ttl: number): void {
    this.entries.delete(key);
    this.entries.set(key, { value, expires: Date.now() + ttl });
    if (this.entries.size > this.capacity) {
      const oldest = this.entries.keys().next();
      if (!oldest.done) this.entries.delete(oldest.value);
    }
  }

  drop(key: string): void {
    this.entries.delete(key);
  }

  /** Forgets everything. A request in flight still answers those who wait for it, but nobody who asks later. */
  clear(): void {
    this.entries.clear();
    this.flights.clear();
  }

  /** Whether an answer is on its way. */
  isLoading(key: string): boolean {
    return this.flights.has(key);
  }

  /** The cached value, or the result of `load`, kept for `ttl` milliseconds. Failures are not kept. */
  get<T>(key: string, ttl: number, load: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    const cached = this.peek<T>(key);
    if (cached !== undefined) return Promise.resolve(cached);
    return this.join<T>(key, this.flights.get(key) ?? this.launch(key, ttl, load), signal);
  }

  private launch<T>(key: string, ttl: number, load: (signal: AbortSignal) => Promise<T>): Flight {
    const controller = new AbortController();
    const flight: Flight = { waiters: 0, controller, promise: Promise.resolve() };
    flight.promise = load(controller.signal)
      .then((value) => {
        if (this.flights.get(key) === flight) this.put(key, value, ttl);
        return value;
      })
      .finally(() => {
        if (this.flights.get(key) === flight) this.flights.delete(key);
      });
    // Every waiter reports the failure itself; this keeps it from also counting as unhandled.
    flight.promise.catch(() => {});
    this.flights.set(key, flight);
    return flight;
  }

  private join<T>(key: string, flight: Flight, signal?: AbortSignal): Promise<T> {
    flight.waiters++;
    if (!signal) return flight.promise as Promise<T>;
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        flight.waiters--;
        if (flight.waiters === 0) {
          if (this.flights.get(key) === flight) this.flights.delete(key);
          flight.controller.abort(signal.reason);
        }
        reject(signal.reason);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      flight.promise.then(
        (value) => {
          signal.removeEventListener("abort", onAbort);
          resolve(value as T);
        },
        (error) => {
          signal.removeEventListener("abort", onAbort);
          reject(error);
        },
      );
    });
  }
}
