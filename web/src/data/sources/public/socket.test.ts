import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answers } from "../fixtures";
import { blockHashOf, connectBlocks } from "./socket";

class FakeSocket {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  sent: string[] = [];
  closed = false;
  constructor(readonly url: string) {}
  send(text: string) {
    this.sent.push(text);
  }
  close() {
    this.closed = true;
  }
}

function connect() {
  let socket!: FakeSocket;
  const handlers = { open: vi.fn(), block: vi.fn(), close: vi.fn() };
  const disconnect = connectBlocks("explorer.example", handlers, (url) => {
    socket = new FakeSocket(url);
    return socket as unknown as WebSocket;
  });
  const receive = (...packets: unknown[]) => {
    for (const data of packets) socket.onmessage?.({ data });
  };
  return { socket, handlers, disconnect, receive };
}

const [hello, connected, block, prices] = answers.socket as [string, string, string, string];
const HASH = "644d44f01d568bded68bdae8c53b0d85a46fa10fc8e494c718fda950fcb1d8a4";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("connectBlocks", () => {
  it("subscribes after the handshake and reports blocks only", () => {
    const { socket, handlers, receive } = connect();
    expect(socket.url).toBe("wss://explorer.example/socket.io/?EIO=3&transport=websocket");
    receive(hello);
    expect(handlers.open).not.toHaveBeenCalled();
    receive(connected);
    expect(handlers.open).toHaveBeenCalledOnce();
    expect(socket.sent).toEqual(['42["subscribe","inv"]']);
    receive(prices, block, new ArrayBuffer(4), '42["tx",{}]');
    expect(handlers.block.mock.calls).toEqual([[HASH]]);
  });

  it("keeps the connection alive and gives up when nothing comes back", () => {
    const { socket, handlers, receive } = connect();
    receive(hello, connected);
    vi.advanceTimersByTime(20_000);
    expect(socket.sent.at(-1)).toBe("2");
    receive("3");
    vi.advanceTimersByTime(19_000);
    expect(handlers.close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(17_000);
    expect(handlers.close).toHaveBeenCalledOnce();
    expect(socket.closed).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reports a closed connection once, and not at all when we closed it", () => {
    const lost = connect();
    lost.receive(hello, connected);
    lost.socket.onerror?.();
    lost.socket.onclose?.();
    expect(lost.handlers.close).toHaveBeenCalledOnce();

    const left = connect();
    left.receive(hello, connected);
    left.disconnect();
    left.socket.onclose?.();
    left.receive(block);
    expect(left.handlers.close).not.toHaveBeenCalled();
    expect(left.handlers.block).not.toHaveBeenCalled();
    expect(left.socket.closed).toBe(true);
  });

  it("survives a browser that refuses to connect", () => {
    const close = vi.fn();
    const refuse = () => {
      throw new Error("blocked");
    };
    connectBlocks("explorer.example", { open: vi.fn(), block: vi.fn(), close }, refuse)();
    expect(close).toHaveBeenCalledOnce();
  });
});

it("reads the hash only from a well formed packet", () => {
  expect(blockHashOf(block)).toBe(HASH);
  expect(blockHashOf('42["block","nonsense"]')).toBeNull();
  expect(blockHashOf(prices)).toBeNull();
});
