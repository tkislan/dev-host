import { Container } from "inversify";
import { PiSessions } from "./pi-sessions.ts";
import { sessionModules } from "./service-registry.ts";
import { SessionFactory } from "./session-factory.ts";

const host = new Container({ defaultScope: "Singleton" });
const sessions = new PiSessions(process.cwd(), new SessionFactory(host, sessionModules));
await sessions.startSession({ prompt: "hi" });
process.stdout.write("Pi has accepted the prompt\n");
