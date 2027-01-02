import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { ContainerModule } from "inversify";
import { PiSettings } from "./pi-settings.ts";
import { IPiSettings } from "./types.ts";

export const piSettingsModule = new ContainerModule(({ bind }) => {
  bind<IPiSettings>(IPiSettings).toResolvedValue(() => new PiSettings(getAgentDir()));
});
