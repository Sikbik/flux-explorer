/**
 * The Flux stats service, which asks every FluxNode about its hardware, its software and its whereabouts.
 *
 * When two different questions reach it at the same moment, it answers one of them with an error. That comes as an
 * ordinary answer, and like any other it is kept for ten minutes, for everybody who asks the same. So this asks one
 * question at a time, and a failed one again in other words.
 */
import { SourceError } from "./contract";
import { HttpClient, parseJson } from "./net/http";
import { pause } from "./net/time";

/** Milliseconds to wait before asking for the second and for the third time. */
const WAITS = [1_500, 4_000];
/** Everybody who asks again within these milliseconds uses the same words, and so shares the answer. */
const TOGETHER = 15_000;

const client = new HttpClient({ bases: ["https://stats.runonflux.io"], concurrency: 1, timeout: 20_000 });

/** These fields of every FluxNode, such as "ip" or "benchmark.bench.cores". */
export async function fetchNodeInfo(fields: readonly string[], signal?: AbortSignal): Promise<unknown[]> {
  const question = `/fluxinfo?projection=${fields.join(",")}`;
  for (let attempt = 0; ; attempt++) {
    const words = attempt === 0 ? "" : `&again=${Math.floor(Date.now() / TOGETHER)}-${attempt}`;
    const { status, body } = await client.get(question + words, { signal });
    const answer = status === 200 ? (parseJson(body, client.name) as { data?: unknown } | null) : null;
    if (Array.isArray(answer?.data)) return answer.data;
    const wait = WAITS[attempt];
    if (wait === undefined)
      throw new SourceError(
        "unavailable",
        "Flux's own statistics service has a problem right now. It is asked again every minute.",
      );
    await pause(wait, signal);
  }
}
