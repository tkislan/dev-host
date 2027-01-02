# 0021: Lay the app's profile over Pi's settings, without changing the machine's file

- Status: Accepted
- Date: 2027-01-02

## Context

The app should control Pi's settings on every machine. It will store a shared profile and send it to each host that
connects, so that new machines and those that were offline get it too, and the profile wins over what is set on the
machine. The app should also be able to change the settings of one machine alone.

Pi reads the user's settings from `settings.json` in its agent directory. It has
[no option for a layer of the host's own, and no way to set any setting by its name](../kb/pi-settings.md).

## Decision

`PiSettings` in `src/pi-settings/` does both:

- **The profile stays in memory, and is merged over the user's settings when a session starts.** The machine's file
  isn't changed. A setting that is removed from the profile falls back to the machine's own value.
- **Pi merges the profile into the user's settings as it merges a folder's.** Objects are merged, and a list takes the
  place of the machine's. A profile with `extensions` therefore drops the extensions that the machine's file names, one
  that blocks dangerous commands included. Only `defaultTools` with nothing but `+name` and `-name` changes the
  machine's list. [An empty one](../kb/pi-settings.md) leaves that list as it is, and turns all built-in tools off on a
  machine without one.
- **The settings of a trusted folder win over the profile**, as they win over the user's own settings in Pi.
- **A change to the machine's own settings is merged into `settings.json`**, and `null` removes a setting.
- **The profile and changes are checked against the schema that Pi's package ships**, so each Pi version brings its own
  rules. The schema allows settings that it doesn't know.
- **No session starts when Pi can't read a settings file, or when the file is empty**, as a failed write can leave it.
  Pi itself goes on with its defaults, without the extensions that the file names or named, and one of them can be there
  to block dangerous commands.

The profile and changes count from a session's next run on, because the host opens a session again for each run
([0018](0018-queue-prompts-in-pi.md)).

## Alternatives

- **Writing the profile into `settings.json`.** Pi in a terminal on the machine would follow the profile too. But the
  machine's own values would be lost, and the host would have to remember which settings came from the profile to remove
  them later.
- **Pi's `applyOverrides()`.** One line, but Pi drops the overrides when it loads a session's extensions.
- **Changing running sessions as well.** Pi can take over 14 settings in the middle of a run. It needs about 10 lines
  that tell each running session of a change, for settings that the next prompt gets anyway.

## Consequences

- Pi in a terminal on the same machine doesn't follow the profile.
- A continued session keeps its model, thinking level and tools, whatever the profile says.
- When the profile's default model can't be used on a machine, Pi runs a new session with another one and doesn't say
  so.
- The host writes `settings.json` without taking Pi's lock. A change that Pi makes to the file in the same moment can be
  lost.
- The host forgets the profile when it stops, so the app has to send it before it starts a session.
- Nothing calls the service yet, so every session runs with the machine's own settings. The calls are to be agreed with
  the app.
