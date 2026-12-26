import {
  sessionEntryToContextMessages,
  type SessionEntry,
  type SessionMessageEntry,
} from "@earendil-works/pi-coding-agent";
import type { AssistantContent, TranscriptEntry } from "../protocol/host-response.schema.d.ts";

type Message = SessionMessageEntry["message"];
type UserMessage = Extract<Message, { role: "user" }>;
type AssistantMessage = Extract<Message, { role: "assistant" }>;

export function toTranscript(entries: SessionEntry[]): TranscriptEntry[] {
  return entries.flatMap((entry) => (entry.type === "message" ? toTranscriptEntries(entry) : []));
}

function toTranscriptEntries(entry: SessionMessageEntry): TranscriptEntry[] {
  const { id, timestamp } = entry;
  // Old session files can hold messages without content, and Pi's function gives them an empty one.
  const [message] = sessionEntryToContextMessages(entry);
  switch (message?.role) {
    case "user":
      return [{ type: "user", id, timestamp, text: textOf(message.content) }];
    case "assistant": {
      const content = message.content.map(toAssistantContent);
      return [{ type: "assistant", id, timestamp, content, error: message.errorMessage }];
    }
    case "toolResult": {
      const { toolCallId, isError } = message;
      const text = textOf(message.content);
      return [{ type: "toolResult", id, timestamp, toolCallId, text, isError }];
    }
    default:
      return [];
  }
}

function toAssistantContent(block: AssistantMessage["content"][number]): AssistantContent {
  switch (block.type) {
    case "text":
      return { type: "text", text: block.text };
    case "thinking":
      return { type: "thinking", text: block.thinking };
    case "toolCall":
      return { type: "toolCall", id: block.id, name: block.name, arguments: block.arguments };
  }
}

function textOf(content: UserMessage["content"]): string {
  if (typeof content === "string") {
    return content;
  }
  return content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
}
