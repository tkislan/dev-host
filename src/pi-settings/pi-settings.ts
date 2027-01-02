import { getPackageDir, SettingsManager } from "@earendil-works/pi-coding-agent";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Compile } from "typebox/schema";
import type { IPiSettings, SettingsValues } from "./types.ts";

// Pi's package doesn't export its schemas.
const validator = Compile(readObject(join(getPackageDir(), "schemas", "settings.schema.json")));

export class PiSettings implements IPiSettings {
  private readonly agentDirectory: string;
  private profile: SettingsValues = {};

  constructor(agentDirectory: string) {
    this.agentDirectory = agentDirectory;
  }

  readMachineSettings(): SettingsValues {
    return { ...this.readFiles(this.agentDirectory, false).getGlobalSettings() };
  }

  changeMachineSettings(changes: SettingsValues): void {
    assertValid(merge({}, changes));
    const settings = merge(this.readMachineSettings(), changes);
    mkdirSync(this.agentDirectory, { recursive: true });
    writeFileSync(join(this.agentDirectory, "settings.json"), JSON.stringify(settings, null, 2));
  }

  setProfile(profile: SettingsValues): void {
    assertValid(profile);
    this.profile = profile;
  }

  createManager(directory: string, projectTrusted: boolean): SettingsManager {
    const files = this.readFiles(directory, projectTrusted);
    const withProfile = layer(files.getGlobalSettings(), this.profile, true).getSettings();
    return layer(withProfile, files.getProjectSettings(), projectTrusted);
  }

  private readFiles(directory: string, projectTrusted: boolean): SettingsManager {
    const files = SettingsManager.create(directory, this.agentDirectory, { projectTrusted });
    const [failed] = files.drainErrors();
    if (failed !== undefined) {
      throw new Error(`Pi can't read ${failed.path}: ${failed.error.message}`);
    }
    return files;
  }
}

/** Merges them as Pi merges a folder's settings into the user's. */
function layer(global: object, project: object, projectTrusted: boolean): SettingsManager {
  const settings = { global: JSON.stringify(global), project: JSON.stringify(project) };
  return SettingsManager.fromStorage(
    {
      withLock: (scope, use) => {
        use(settings[scope]);
      },
    },
    { projectTrusted },
  );
}

function assertValid(settings: SettingsValues): void {
  const [valid, errors] = validator.Errors(settings);
  if (!valid) {
    const mismatches = errors.map(({ instancePath, message }) => `${instancePath} ${message}`);
    throw new Error(`Invalid Pi settings: ${mismatches.join(", ")}`);
  }
}

function merge(settings: object, changes: SettingsValues): SettingsValues {
  const merged: SettingsValues = { ...settings };
  for (const [name, value] of Object.entries(changes)) {
    if (value === null) {
      delete merged[name];
    } else if (isObject(value)) {
      const current = merged[name];
      merged[name] = merge(isObject(current) ? current : {}, value);
    } else {
      merged[name] = value;
    }
  }
  return merged;
}

function readObject(path: string): Record<string, unknown> {
  const value: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!isObject(value)) {
    throw new Error(`${path} doesn't hold an object`);
  }
  return value;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
