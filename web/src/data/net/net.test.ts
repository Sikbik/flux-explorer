import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { transparentKind } from "@/chain/address";
import type { SourceError } from "@/data/contract";
import { decodeAddress, encodeAddress } from "./base58";
import * as is from "./check";
import { HttpClient, parseJson } from "./http";
import { acquireAny, Limiter } from "./limiter";
import { Memo } from "./memo";
import { pause } from "./time";

const kind = (of: SourceError["kind"], message?: RegExp) =>
  expect.objectContaining({
    name: "SourceError",
    kind: of,
    ...(message && { message: expect.stringMatching(message) }),
  });

describe("Limiter", () => {
  it("hands out slots in order and takes each back once", async () => {
    const limiter = new Limiter(1);
    const first = limiter.tryAcquire()!;
    expect(limiter.tryAcquire()).toBeNull();
    const order: string[] = [];
    const second = acquireAny([limiter]).then(({ release }) => {
      order.push("second");
      return release;
    });
    const third = acquireAny([limiter]).then(({ release }) => {
      order.push("third");
      return release;
    });
    first();
    first();
    const release = await second;
    await Promise.resolve();
    expect(order).toEqual(["second"]);
    release();
    (await third)();
    expect(order).toEqual(["second", "third"]);
    expect(limiter.tryAcquire()).not.toBeNull();
  });

  it("takes whichever host is free first and leaves the other queue", async () => {
    const [a, b] = [new Limiter(1), new Limiter(1)];
    const [holdA, holdB] = [a.tryAcquire()!, b.tryAcquire()!];
    const waiting = acquireAny([a, b]);
    holdB();
    const { index, release } = await waiting;
    expect(index).toBe(1);
    holdA();
    // Nobody is queued for the first host any more, so its slot is free.
    expect(a.tryAcquire()).not.toBeNull();
    release();
    expect(b.tryAcquire()).not.toBeNull();
  });

  it("lets a waiter give up", async () => {
    const limiter = new Limiter(1);
    const release = limiter.tryAcquire()!;
    const controller = new AbortController();
    const waiting = acquireAny([limiter], controller.signal);
    controller.abort(new Error("gone"));
    await expect(waiting).rejects.toThrow("gone");
    release();
    expect(limiter.tryAcquire()).not.toBeNull();
    await expect(acquireAny([limiter], controller.signal)).rejects.toThrow("gone");
  });
});

describe("Memo", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("shares one request, keeps the answer for its time and then asks again", async () => {
    const memo = new Memo();
    const load = vi.fn(async () => ({ n: load.mock.calls.length }));
    const [a, b] = await Promise.all([memo.get("k", 1_000, load), memo.get("k", 1_000, load)]);
    expect(a).toBe(b);
    vi.advanceTimersByTime(999);
    expect(await memo.get("k", 1_000, load)).toBe(a);
    vi.advanceTimersByTime(1);
    expect(await memo.get("k", 1_000, load)).toEqual({ n: 2 });
    memo.drop("k");
    expect(memo.peek("k")).toBeUndefined();
  });

  it("cancels a request only when everyone waiting for it has given up", async () => {
    const memo = new Memo();
    let signal!: AbortSignal;
    let answer!: (value: string) => void;
    const load = (s: AbortSignal) => {
      signal = s;
      return new Promise<string>((resolve) => {
        answer = resolve;
      });
    };
    const [one, two] = [new AbortController(), new AbortController()];
    const first = memo.get("k", 1_000, load, one.signal);
    const second = memo.get("k", 1_000, load, two.signal);
    one.abort();
    await expect(first).rejects.toBe(one.signal.reason);
    expect(signal.aborted).toBe(false);
    answer("value");
    expect(await second).toBe("value");

    const third = memo.get("other", 1_000, load, two.signal);
    two.abort();
    await expect(third).rejects.toBe(two.signal.reason);
    expect(signal.aborted).toBe(true);
    // The next caller starts over instead of joining the cancelled request.
    const fourth = memo.get("other", 1_000, load);
    answer("fresh");
    expect(await fourth).toBe("fresh");
  });

  it("forgets on demand, also the answers still on their way", async () => {
    const memo = new Memo();
    const answers: ((value: string) => void)[] = [];
    const load = () => new Promise<string>((resolve) => answers.push(resolve));
    memo.put("kept", 1, 1_000);
    const early = memo.get("k", 1_000, load);
    expect(memo.isLoading("k")).toBe(true);
    memo.clear();
    expect([memo.peek("kept"), memo.isLoading("k")]).toEqual([undefined, false]);
    const late = memo.get("k", 1_000, load);
    answers[1]!("new");
    expect(await late).toBe("new");
    // Who asked before still gets the old answer, but it does not replace the new one.
    answers[0]!("old");
    expect(await early).toBe("old");
    expect(memo.peek("k")).toBe("new");
  });

  it("does not keep failures, and forgets what was not used for longest", async () => {
    const memo = new Memo(2);
    await expect(memo.get("k", 1_000, () => Promise.reject(new Error("down")))).rejects.toThrow("down");
    expect(await memo.get("k", 1_000, async () => 1)).toBe(1);
    memo.put("b", 2, 1_000);
    memo.peek("k");
    memo.put("c", 3, 1_000);
    expect([memo.peek("k"), memo.peek("b"), memo.peek("c")]).toEqual([1, undefined, 3]);
  });
});

describe("HttpClient", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const respond = (...answers: (Response | Error)[]) =>
    vi.fn(async (_url: string, _init?: RequestInit): Promise<Response> => {
      const answer = answers.shift() ?? new Response("ok");
      if (answer instanceof Error) throw answer;
      return answer;
    });
  const client = (fetchFn: ReturnType<typeof respond>, ...bases: string[]) =>
    new HttpClient({ bases, fetch: fetchFn as unknown as typeof fetch });

  it("moves on to a mirror that answers, and stays there", async () => {
    const fetchFn = respond(new Response("", { status: 502 }), new Response("one"), new Response("two"));
    const http = client(fetchFn, "https://a.example/api", "https://b.example/api");
    expect(await http.get("/x")).toEqual({ status: 200, body: "one", etag: null });
    await http.get("/y");
    expect(fetchFn.mock.calls.map(([url]) => url)).toEqual([
      "https://a.example/api/x",
      "https://b.example/api/x",
      "https://b.example/api/y",
    ]);
    expect(http.name).toBe("b.example");
    expect(fetchFn.mock.calls[0]![1]).toMatchObject({ credentials: "omit" });
  });

  it("asks a single host again after a moment, then reports it as unavailable", async () => {
    const fetchFn = respond(new TypeError("network"), new Response("", { status: 429 }));
    const result = expect(client(fetchFn, "https://a.example").get("/x")).rejects.toEqual(kind("unavailable", /429/));
    await vi.advanceTimersByTimeAsync(400);
    await result;
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("leaves other statuses, and errors that explain themselves, to the caller", async () => {
    const body = '{"error":{"code":"index_building","message":"wait"}}';
    const fetchFn = respond(new Response("no", { status: 404 }), new Response(body, { status: 503 }));
    const http = client(fetchFn, "https://a.example");
    expect(await http.get("/x")).toMatchObject({ status: 404, body: "no" });
    expect(await http.get("/x")).toMatchObject({ status: 503, body });
  });

  it("asks whether a version still holds only when it is given one", async () => {
    const fetchFn = respond(
      new Response("one", { headers: { etag: '"v1"' } }),
      new Response(null, { status: 304, headers: { etag: '"v1"' } }),
    );
    const http = client(fetchFn, "https://a.example");
    expect(await http.get("/x")).toEqual({ status: 200, body: "one", etag: '"v1"' });
    expect(await http.get("/x", { etag: '"v1"' })).toMatchObject({ status: 304, body: "" });
    // The header would cost the public APIs another request to allow it.
    const headers = fetchFn.mock.calls.map(([, init]) => init!.headers);
    expect(headers).toEqual([{ accept: "application/json" }, { accept: "application/json", "if-none-match": '"v1"' }]);
  });

  it("refuses answers beyond the size it was given", async () => {
    const http = client(respond(new Response("x".repeat(50)), new Response("x".repeat(50))), "https://a.example");
    await expect(http.get("/x", { maxSize: 49 })).rejects.toEqual(kind("unsupported"));
    expect((await http.get("/x", { maxSize: 50 })).body).toHaveLength(50);
  });

  it("passes the caller's cancellation on as it is", async () => {
    const hang = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_, reject) => {
          init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason));
        }),
    );
    const http = new HttpClient({ bases: ["https://a.example"], fetch: hang as unknown as typeof fetch });
    const controller = new AbortController();
    const request = http.get("/x", { signal: controller.signal });
    await Promise.resolve();
    controller.abort();
    await expect(request).rejects.toBe(controller.signal.reason);
    expect(hang).toHaveBeenCalledOnce();
  });

  it("runs at most four requests at a time", async () => {
    let running = 0;
    let most = 0;
    const slow = async () => {
      most = Math.max(most, ++running);
      await pause(10);
      running--;
      return new Response("ok");
    };
    const http = new HttpClient({ bases: ["https://a.example"], fetch: slow as unknown as typeof fetch });
    const all = Promise.all(Array.from({ length: 11 }, () => http.get("/x")));
    await vi.advanceTimersByTimeAsync(40);
    expect(await all).toHaveLength(11);
    expect(most).toBe(4);
  });

  it("says so when an answer is not JSON", () => {
    expect(() => parseJson("<html>", "a.example")).toThrow(kind("invalid", /a\.example/));
  });
});

describe("expectShape", () => {
  const shape = is.shape<{ id: string; n: number; sub?: { flag: boolean }[]; amount: string | null }>({
    id: is.hash,
    n: is.count,
    sub: is.optional(is.list(is.shape<{ flag: boolean }>({ flag: is.flag }))),
    amount: is.nullable(is.amount),
  });
  const good = { id: "ab".repeat(32), n: 3, sub: [{ flag: true }], amount: "-12", more: "is fine" };

  it("returns what fits", () => {
    expect(is.expectShape(shape, good, "thing")).toBe(good);
    expect(is.expectShape(shape, { ...good, sub: undefined, amount: null }, "thing")).toBeTruthy();
  });

  it("writes null for what a server leaves blank, wherever that is", () => {
    const place = is.shape<{ ip: string | null; name: string }>({
      ip: is.nullable(is.blankAsNull(is.text)),
      name: is.text,
    });
    const answer = {
      first: { ip: "", name: "" },
      all: [
        { ip: "192.0.2.1", name: "a" },
        { ip: "", name: "b" },
      ],
    };
    const check = is.shape<typeof answer>({ first: place, all: is.list(place) });
    expect(is.expectShape(check, answer, "places")).toEqual({
      first: { ip: null, name: "" },
      all: [
        { ip: "192.0.2.1", name: "a" },
        { ip: null, name: "b" },
      ],
    });
  });

  it.each([
    [{ ...good, n: -1 }, "n should be a whole number, not number"],
    [{ ...good, n: "3" }, "n should be a whole number, not string"],
    [{ ...good, id: "AB".repeat(32) }, "id should be 64 hex digits, not string"],
    [{ ...good, amount: 12 }, "amount should be an amount in zatoshis as a string, not number"],
    [{ ...good, sub: [{ flag: true }, {}] }, "sub[1].flag should be true or false, not undefined"],
    [{ ...good, sub: {} }, "sub should be a list, not object"],
    [[], "the answer should be an object, not a list"],
    [null, "the answer should be an object, not null"],
  ])("names the first field that does not fit (%#)", (value, message) => {
    expect(() => is.expectShape(shape, value, "thing")).toThrow(
      expect.objectContaining({ kind: "invalid", message: `Unexpected thing: ${message}.` }),
    );
  });
});

describe("addresses", () => {
  it("are written and read back", () => {
    const hash = Uint8Array.from({ length: 20 }, (_, i) => i * 13);
    for (const type of ["p2pkh", "p2sh"] as const) {
      const address = encodeAddress(type, hash);
      expect(transparentKind(address)).toBe(type);
      expect(decodeAddress(address)).toEqual(hash);
    }
    expect(decodeAddress("t1 not base58")).toBeNull();
    expect(decodeAddress("zzzz".repeat(20))).toBeNull();
  });
});
