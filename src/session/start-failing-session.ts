import { Container } from "inversify";
import { fakeConfig } from "../config/fake-config.ts";
import { IConfig } from "../config/config.ts";
import { PiSessions } from "./pi-sessions.ts";
import { sessionModules } from "./service-registry.ts";
import { SessionFactory } from "./session-factory.ts";

const host = new Container({ defaultScope: "Singleton" });
const config = fakeConfig();
host.bind<IConfig>(IConfig).toConstantValue(config);
const sessions = new PiSessions(process.cwd(), new SessionFactory(host, sessionModules), config);
await sessions.startSession({ prompt: "hi" });
process.stdout.write("Pi has accepted the prompt\n");
