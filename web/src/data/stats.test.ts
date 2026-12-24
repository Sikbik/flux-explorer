import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchNodeInfo } from "./stats";

const good = () => Response.json({ status: "success", data: [{ ip: "192.0.2.1" }] });
/** What the service sends when it was busy with another question. The status of it is 200. */
const busy = () =>
  Response.json({ status: "error", data: { name: "Error", message: "Internal error. Try again later" } });

const serve = (answer: (url: string) => Response | Promise<Response>) => {
  const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
    init?.signal?.throwIfAborted();
    return answer(url);
  });
  vi.stubGlobal("fetch", fetchFn);
  return () => fetchFn.mock.calls.map(([url]) => url.replace("https://stats.runonflux.io", ""));
};

beforeEach(() => vi.useFakeTimers({ now: 1_800_000_000_000 }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("fetchNodeInfo", () => {
  it("asks in the same words as everybody, for whom the service keeps the answer", async () => {
    const asked = serve(good);
    expect(await fetchNodeInfo(["ip", "geolocation"])).toEqual([{ ip: "192.0.2.1" }]);
    expect(asked()).toEqual(["/fluxinfo?projection=ip,geolocation"]);
  });

  it("asks again in other words, since the service keeps an error as well", async () => {
    const kept = new Set(["/fluxinfo?projection=ip"]);
    const asked = serve((url) => (kept.has(url.replace("https://stats.runonflux.io", "")) ? busy() : good()));
    const answers = Promise.all([fetchNodeInfo(["ip"]), fetchNodeInfo(["ip"])]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await answers).toHaveLength(2);
    const again = asked().filter((url) => !kept.has(url));
    expect(again[0]).toMatch(/^\/fluxinfo\?projection=ip&again=\d+-1$/);
    // Those who ask at about the same time share the new words too.
    expect(new Set(again).size).toBe(1);
  });

  it("asks one question at a time", async () => {
    let open = 0;
    let most = 0;
    serve(async () => {
      most = Math.max(most, ++open);
      await new Promise((resolve) => setTimeout(resolve, 300));
      open--;
      return good();
    });
    const answers = Promise.all([fetchNodeInfo(["ip"]), fetchNodeInfo(["flux.version"]), fetchNodeInfo(["apps"])]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await answers).toHaveLength(3);
    expect(most).toBe(1);
  });

  it("gives up after the third time, each in words of its own", async () => {
    const asked = serve(busy);
    const answer = fetchNodeInfo(["ip"]).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await answer).toMatchObject({ kind: "unavailable" });
    expect(new Set(asked()).size).toBe(3);
  });

  it("stops asking when nobody waits for the answer any more", async () => {
    const asked = serve(busy);
    const controller = new AbortController();
    const answer = fetchNodeInfo(["ip"], controller.signal).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(500);
    controller.abort();
    expect(await answer).toBe(controller.signal.reason);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(asked()).toHaveLength(1);
  });
});
