import { Compile } from "typebox/compile";
import notificationSchema from "../../protocol/server-notification.schema.json" with { type: "json" };
import requestSchema from "../../protocol/server-request.schema.json" with { type: "json" };
import type { ServerNotification } from "../protocol/server-notification.schema.d.ts";
import type { ServerRequest } from "../protocol/server-request.schema.d.ts";

const notificationValidator = Compile(notificationSchema);
const requestValidator = Compile(requestSchema);

export interface IncomingCall {
  id: number;
  /** `undefined` when the method is unknown, or the call doesn't match the schema. */
  request: ServerRequest | undefined;
}

/** Returns `undefined`, and never throws, for text that isn't valid JSON or doesn't match the schema. */
export function parseServerNotification(text: string): ServerNotification | undefined {
  const message = parseJson(text);
  return isServerNotification(message) ? message : undefined;
}

/** Returns `undefined`, and never throws, for text without an `id` that an answer can carry. */
export function parseCall(text: string): IncomingCall | undefined {
  const message = parseJson(text);
  if (!hasCallId(message)) {
    return undefined;
  }
  return { id: message.id, request: isServerRequest(message) ? message : undefined };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isServerNotification(message: unknown): message is ServerNotification {
  return notificationValidator.Check(message);
}

function isServerRequest(message: unknown): message is ServerRequest {
  return requestValidator.Check(message);
}

// typebox doesn't check the `uint32` format, and no other number fits the 4 bytes of a content frame.
function hasCallId(message: unknown): message is { id: number } {
  return (
    typeof message === "object" &&
    message !== null &&
    "id" in message &&
    typeof message.id === "number" &&
    Number.isInteger(message.id) &&
    message.id >= 0 &&
    message.id <= 0xffff_ffff
  );
}
