import { Compile } from "typebox/compile";
import schema from "../../protocol/server-notification.schema.json" with { type: "json" };
import type { ServerNotification } from "../protocol/server-notification.schema.d.ts";

const validator = Compile(schema);

/** Returns `undefined`, and never throws, for text that isn't valid JSON or doesn't match the schema. */
export function parseServerNotification(text: string): ServerNotification | undefined {
  let message: unknown;
  try {
    message = JSON.parse(text);
  } catch {
    return undefined;
  }
  return isServerNotification(message) ? message : undefined;
}

function isServerNotification(message: unknown): message is ServerNotification {
  return validator.Check(message);
}
