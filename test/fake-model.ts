import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
// Pi's extension loader can't resolve `@earendil-works/pi-ai/providers/faux`.
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxThinking,
  fauxToolCall,
  type FauxResponseFactory,
} from "../node_modules/@earendil-works/pi-ai/dist/providers/faux.js";

const faux = fauxProvider({ provider: "fake", models: [{ id: "fake-1", reasoning: true }] });

const reply: FauxResponseFactory = ({ messages }) => {
  // Each response is used once.
  faux.appendResponses([reply]);
  const last = messages.at(-1);
  const prompt = last?.role === "user" ? textOf(last.content) : "";
  if (prompt === "fail") {
    return fauxAssistantMessage("", { stopReason: "error", errorMessage: "The model is broken" });
  }
  if (prompt.startsWith("run ")) {
    const command = prompt.slice("run ".length);
    return fauxAssistantMessage(
      [
        fauxThinking("Thinking"),
        fauxText("Running"),
        fauxToolCall("bash", { command }, { id: "call-1" }),
      ],
      { stopReason: "toolUse" },
    );
  }
  return fauxAssistantMessage("Done");
};
faux.setResponses([reply]);

function textOf(content: string | { type: string; text?: string }[]): string {
  return typeof content === "string" ? content : content.map(({ text }) => text ?? "").join("");
}

/** Runs the prompt `run <command>` in `bash`, fails on `fail`, and answers anything else with `Done`. */
export default function registerFakeModel(pi: ExtensionAPI): void {
  pi.registerProvider(faux.provider);
}
