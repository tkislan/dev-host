import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { Duplex } from "node:stream";
import type { GitStatus, HostNotification } from "../protocol/host-notification.schema.d.ts";

export const TEXT = 0x1;
export const BINARY = 0x2;
export const CLOSE = 0x8;
const PING = 0x9;
const PONG = 0xa;

export const REGISTERED = JSON.stringify({
  type: "notification",
  jsonrpc: "2.0",
  method: "registered",
});

export type FakeApp = Awaited<ReturnType<typeof startFakeApp>>;

interface Handshake {
  request: IncomingMessage;
  socket: Duplex;
}

/** Listens on this machine, and leaves each handshake and message to the test. */
export async function startFakeApp() {
  const sockets = new Set<Duplex>();
  const server = createServer().listen(0, "127.0.0.1");
  server.on("connection", (socket) => sockets.add(socket));
  await once(server, "listening");
  const address = server.address();
  assert(typeof address === "object" && address !== null);
  return {
    server,
    url: `ws://127.0.0.1:${address.port}`,
    close() {
      server.close();
      for (const socket of sockets) {
        socket.destroy();
      }
    },
  };
}

export function gitStatusMessage(status: GitStatus | null): HostNotification {
  return { jsonrpc: "2.0", method: "gitStatus", params: { status } };
}

export function nextHandshake(server: Server): Promise<Handshake> {
  return new Promise((resolve) => {
    server.once("upgrade", (request, socket) => resolve({ request, socket }));
  });
}

export function accept({ request, socket }: Handshake): void {
  const key = `${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`;
  socket.write(
    [
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${createHash("sha1").update(key).digest("base64")}`,
      "\r\n",
    ].join("\r\n"),
  );
}

export function sendFrame(socket: Duplex, opcode: number, payload: string): void {
  const data = Buffer.from(payload);
  socket.write(Buffer.concat([frameHeader(opcode, data.length), data]));
}

function frameHeader(opcode: number, length: number): Buffer {
  if (length < 126) {
    return Buffer.from([0x80 | opcode, length]);
  }
  const long = length > 0xffff;
  const header = Buffer.alloc(long ? 10 : 4);
  header.writeUInt8(0x80 | opcode, 0);
  header.writeUInt8(long ? 127 : 126, 1);
  if (long) {
    header.writeBigUInt64BE(BigInt(length), 2);
  } else {
    header.writeUInt16BE(length, 2);
  }
  return header;
}

export function sendCall(socket: Duplex, id: number, method: string, params?: object): void {
  sendFrame(socket, TEXT, JSON.stringify({ type: "call", jsonrpc: "2.0", id, method, params }));
}

export function sendNotification(socket: Duplex, method: string, params: object): void {
  sendFrame(socket, TEXT, JSON.stringify({ type: "notification", jsonrpc: "2.0", method, params }));
}

/** Node's client sends each message as one frame. */
export async function receiveFrame(socket: Duplex): Promise<{ opcode: number; payload: Buffer }> {
  const header = await receiveBytes(socket, 2);
  let length = header.readUInt8(1) & 0x7f;
  if (length === 126) {
    length = (await receiveBytes(socket, 2)).readUInt16BE();
  } else if (length === 127) {
    length = Number((await receiveBytes(socket, 8)).readBigUInt64BE());
  }
  const mask = await receiveBytes(socket, 4);
  const masked = await receiveBytes(socket, length);
  const payload = Buffer.from(masked.map((byte, index) => byte ^ mask.readUInt8(index % 4)));
  return { opcode: header.readUInt8(0) & 0x0f, payload };
}

async function receiveBytes(socket: Duplex, count: number): Promise<Buffer> {
  const parts: Buffer[] = [];
  let missing = count;
  while (missing > 0) {
    // `read()` gives `null` if asked for more than has arrived, and retrying on `readable` then starves the socket.
    const part: unknown = socket.read(Math.min(missing, socket.readableLength));
    if (part === null) {
      await once(socket, "readable");
    } else {
      assert(Buffer.isBuffer(part));
      parts.push(part);
      missing -= part.length;
    }
  }
  return Buffer.concat(parts);
}

export async function receiveMessage(socket: Duplex): Promise<unknown> {
  const { opcode, payload } = await receiveFrame(socket);
  assert.equal(opcode, TEXT, `The client sent no message, but a frame with opcode ${opcode}`);
  return JSON.parse(payload.toString());
}

export async function confirmRegistration(socket: Duplex): Promise<unknown> {
  sendFrame(socket, TEXT, REGISTERED);
  sendFrame(socket, PING, "?");
  const message = await receiveMessage(socket);
  assert.equal((await receiveFrame(socket)).opcode, PONG, "The client sent a second message");
  return message;
}

export async function assertNothingSent(socket: Duplex): Promise<void> {
  // A pong can overtake what an earlier frame makes the client send a microtask later, but a second pong can't.
  for (let ping = 0; ping < 2; ping += 1) {
    sendFrame(socket, PING, "?");
    assert.equal((await receiveFrame(socket)).opcode, PONG);
  }
}
