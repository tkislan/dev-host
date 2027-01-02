import { Compile } from "typebox/compile";
import messageSchema from "../../protocol/server-message.schema.json" with { type: "json" };
import type {
  ServerMessage,
  ServerNotification,
  ServerRequest,
} from "../protocol/server-message.schema.d.ts";

const messageValidator = Compile(messageSchema);

export interface IncomingCall {
  type: "call";
  id: number;
  /** `undefined` when the method is unknown, or the call doesn't match the schema. */
  request: ServerRequest | undefined;
}

/** Returns `undefined`, and never throws, for what is neither a notification nor a call that can be answered. */
export function parseMessage(data: unknown): IncomingCall | ServerNotification | undefined {
  const message = typeof data === "string" ? parseJson(data) : undefined;
  if (isCall(message)) {
    const request = isServerMessage(message) ? message : undefined;
    return { type: "call", id: message.id, request };
  }
  return isServerMessage(message) && message.type === "notification" ? message : undefined;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isServerMessage(message: unknown): message is ServerMessage {
  return messageValidator.Check(message);
}

// typebox doesn't check the `uint32` format, which an answer's `id` has to have.
function isCall(message: unknown): message is { type: "call"; id: number } {
  return (
    typeof message === "object" &&
    message !== null &&
    "type" in message &&
    message.type === "call" &&
    "id" in message &&
    typeof message.id === "number" &&
    Number.isInteger(message.id) &&
    message.id >= 0 &&
    message.id <= 0xffff_ffff
  );
}
