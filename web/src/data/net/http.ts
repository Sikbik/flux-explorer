/** HTTP GET against one service: limited concurrency, time and size limits, mirrors, SourceError kinds. */
import { SourceError } from "@/data/contract";
import { acquireAny, Limiter, type Release } from "./limiter";
import { pause } from "./time";

export interface HttpAnswer {
  status: number;
  body: string;
  /** names this version of the answer */
  etag: string | null;
}

export interface HttpRequest {
  signal?: AbortSignal;
  /** milliseconds */
  timeout?: number;
  /** refuse answers with more characters than this */
  maxSize?: number;
  /** the version already here; status 304 without a body says it is still the current one */
  etag?: string;
  /** a slot taken beforehand with acquireAny; released when the request is done */
  slot?: Release;
  /** how often to try, mirrors included (default: every mirror once, but at least twice) */
  attempts?: number;
}

export interface HttpClientOptions {
  /** the service and its mirrors in order of preference, without a trailing slash */
  bases: readonly string[];
  /** what messages call the service (default: its host name) */
  name?: string;
  concurrency?: number;
  timeout?: number;
  fetch?: typeof fetch;
}

const RETRY_DELAY = 400;

export class HttpClient {
  readonly limiter: Limiter;
  private readonly bases: readonly string[];
  private readonly fixedName: string | undefined;
  private readonly timeout: number;
  private readonly fetchFn: typeof fetch;
  private preferred = 0;

  constructor(options: HttpClientOptions) {
    this.bases = options.bases;
    this.fixedName = options.name;
    this.limiter = new Limiter(options.concurrency ?? 4);
    this.timeout = options.timeout ?? 15_000;
    this.fetchFn = options.fetch ?? ((input, init) => fetch(input, init));
  }

  /** For messages. */
  get name(): string {
    return this.nameOf(this.bases[this.preferred] ?? "");
  }

  private nameOf(base: string): string {
    return this.fixedName ?? /^https?:\/\/([^/]+)/.exec(base)?.[1] ?? "The server";
  }

  /**
   * Resolves for any status the caller can interpret. A service that fails or cannot be reached is
   * tried once more, on the next mirror if there is one, and then thrown as "unavailable".
   */
  async get(path: string, request: HttpRequest = {}): Promise<HttpAnswer> {
    const release = request.slot ?? (await acquireAny([this.limiter], request.signal)).release;
    try {
      const attempts = request.attempts ?? Math.max(2, this.bases.length);
      const first = this.preferred;
      for (let attempt = 0; ; attempt++) {
        const index = (first + attempt) % this.bases.length;
        try {
          const answer = await this.once(this.bases[index]!, path, request);
          this.preferred = index;
          return answer;
        } catch (error) {
          const retry = error instanceof SourceError && error.kind === "unavailable" && attempt + 1 < attempts;
          if (!retry) throw error;
          if (this.bases.length === 1) await pause(RETRY_DELAY, request.signal);
        }
      }
    } finally {
      release();
    }
  }

  private async once(base: string, path: string, request: HttpRequest): Promise<HttpAnswer> {
    const limit = request.timeout ?? this.timeout;
    const timer = AbortSignal.timeout(limit);
    const signal = request.signal ? AbortSignal.any([request.signal, timer]) : timer;
    const host = this.nameOf(base);
    try {
      const response = await this.fetchFn(base + path, {
        signal,
        credentials: "omit",
        headers: { accept: "application/json", ...(request.etag && { "if-none-match": request.etag }) },
      });
      if (response.status >= 500 || response.status === 429) {
        // An error with an explanation (fluxd-rattle sends one) is an answer, and the caller reads it.
        const body = await response.text().catch(() => "");
        if (body.startsWith('{"error"')) return { status: response.status, body, etag: null };
        throw new SourceError("unavailable", `${host} answered with an error (HTTP ${response.status}).`);
      }
      const body = await readBody(response, host, request.maxSize);
      return { status: response.status, body, etag: response.headers.get("etag") };
    } catch (error) {
      if (request.signal?.aborted) throw request.signal.reason;
      if (error instanceof SourceError) throw error;
      const message = timer.aborted
        ? `${host} did not answer within ${Math.round(limit / 1000)} seconds.`
        : `${host} could not be reached.`;
      throw new SourceError("unavailable", message, { cause: error });
    }
  }
}

async function readBody(response: Response, host: string, maxSize?: number): Promise<string> {
  if (maxSize === undefined || !response.body) return response.text();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    text += decoder.decode(value, { stream: true });
    if (text.length > maxSize) {
      await reader.cancel().catch(() => {});
      throw new SourceError("unsupported", `The answer from ${host} is too large to load here.`);
    }
  }
}

export function parseJson(body: string, host: string): unknown {
  try {
    return JSON.parse(body);
  } catch (cause) {
    throw new SourceError("invalid", `${host} sent an answer that is not JSON.`, { cause });
  }
}
