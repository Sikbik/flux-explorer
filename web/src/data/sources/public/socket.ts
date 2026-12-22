/**
 * New blocks from the explorer's websocket. It speaks Socket.IO 2 (Engine.IO 3), of which the feed
 * needs only a handshake, one subscription and a ping, so there is no client library.
 *
 * Packets are text: "0{...}" opens, "40" connects, "42[name, payload]" is an event, "2" asks for a "3".
 */
export interface SocketHandlers {
  open(): void;
  block(hash: string): void;
  close(): void;
}

const PING_MS = 20_000;
const PONG_TIMEOUT_MS = 15_000;

export function connectBlocks(
  host: string,
  handlers: SocketHandlers,
  create: (url: string) => WebSocket = (url) => new WebSocket(url),
): () => void {
  let socket: WebSocket;
  try {
    socket = create(`wss://${host}/socket.io/?EIO=3&transport=websocket`);
  } catch {
    handlers.close();
    return () => {};
  }
  let closed = false;
  let ping: ReturnType<typeof setInterval> | undefined;
  let pong: ReturnType<typeof setTimeout> | undefined;

  const end = (tell: boolean) => {
    if (closed) return;
    closed = true;
    clearInterval(ping);
    clearTimeout(pong);
    socket.close();
    if (tell) handlers.close();
  };

  socket.onmessage = ({ data }) => {
    if (closed || typeof data !== "string") return;
    if (data === "3") {
      clearTimeout(pong);
    } else if (data === "40") {
      socket.send('42["subscribe","inv"]');
      ping = setInterval(() => {
        socket.send("2");
        clearTimeout(pong);
        pong = setTimeout(() => end(true), PONG_TIMEOUT_MS);
      }, PING_MS);
      handlers.open();
    } else if (data === "41" || data === "1") {
      end(true);
    } else if (data.startsWith('42["block"')) {
      const hash = blockHashOf(data);
      if (hash) handlers.block(hash);
    }
  };
  socket.onerror = () => end(true);
  socket.onclose = () => end(true);
  return () => end(false);
}

/** `42["block","<hash>"]`; transactions, prices and node info share the channel and are ignored. */
export function blockHashOf(packet: string): string | null {
  return /^42\["block","([0-9a-f]{64})"\]$/.exec(packet)?.[1] ?? null;
}
