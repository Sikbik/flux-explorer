import { focusManager, InfiniteQueryObserver, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClient } from "./client";

const MINUTE = 60_000;
let client: ReturnType<typeof createClient>;

beforeEach(() => {
  vi.useFakeTimers();
  client = createClient();
  client.mount();
});
afterEach(() => {
  client.unmount();
  client.clear();
  focusManager.setFocused(undefined);
  vi.useRealTimers();
});

/** Puts the tab in the background for a while. */
async function away(time: number) {
  focusManager.setFocused(false);
  await vi.advanceTimersByTimeAsync(time);
  focusManager.setFocused(true);
  await vi.advanceTimersByTimeAsync(0);
}

describe("a tab that comes back from the background", () => {
  it("asks at once for what has aged, and not when the timer is due", async () => {
    const queryFn = vi.fn(async () => "nodes");
    const observer = new QueryObserver(client, {
      queryKey: ["nodes"],
      queryFn,
      staleTime: MINUTE,
      refetchInterval: 3 * MINUTE,
    });
    const stop = observer.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(queryFn).toHaveBeenCalledTimes(1);
    await away(65 * MINUTE);
    expect(queryFn).toHaveBeenCalledTimes(2);
    stop();
  });

  it("leaves alone what is still fresh", async () => {
    const queryFn = vi.fn(async () => "nodes");
    const stop = new QueryObserver(client, { queryKey: ["nodes"], queryFn, staleTime: MINUTE }).subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);
    await away(MINUTE / 2);
    expect(queryFn).toHaveBeenCalledTimes(1);
    stop();
  });

  it("reads a list again, but not one that is many pages deep", async () => {
    const queryFn = vi.fn(async ({ pageParam }: { pageParam: number }) => pageParam);
    const observer = new InfiniteQueryObserver(client, {
      queryKey: ["history"],
      queryFn,
      initialPageParam: 0,
      getNextPageParam: (last: number) => last + 1,
      staleTime: MINUTE,
    });
    const stop = observer.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);
    await observer.fetchNextPage();
    expect(queryFn).toHaveBeenCalledTimes(2);
    await away(5 * MINUTE);
    expect(queryFn).toHaveBeenCalledTimes(4);
    await observer.fetchNextPage();
    await observer.fetchNextPage();
    expect(queryFn).toHaveBeenCalledTimes(6);
    await away(5 * MINUTE);
    expect(queryFn).toHaveBeenCalledTimes(6);
    stop();
  });
});
