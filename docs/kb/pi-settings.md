# Pi's settings and its other configuration files

What a host can read and change, and when a change reaches a session.

Tried on 2027-01-02 with Pi 1.12.0 on Node 26.15.1, through the SDK, with [the fake model](pi-with-a-fake-model.md),
unless a point says that it was read in `dist/`.

## Reading and writing `settings.json`

- **Nothing in Pi sets any setting by its name.** `SettingsManager` has a setter for 52 of the 76 settings in
  `docs/settings.md`. `defaultTools`, `thinkingBudgets`, the numbers in `compaction` and `retry`, and
  `websocketConnectTimeoutMs` are among those without one. RPC mode has commands for the model, the thinking level, both
  queue modes, automatic compaction and automatic retry only (`docs/rpc-commands.md`).
- **`getGlobalSettings()`, `getProjectSettings()` and `getSettings()` return whole objects**: the user's, the folder's,
  and both merged. Setters write only to the user's file, except those for a folder's packages and resource paths.
- **A setter keeps what it doesn't know.** It reads the file again and replaces only its own key, so two managers that
  wrote different keys both got their change in, and a made-up key stayed.
- **Pi renames old settings when it reads a file**, such as `queueMode` to `steeringMode`. `getGlobalSettings()` has the
  new name, and any setter writes it to the file. The host's changes are merged into the renamed settings, so a setting
  has to be removed by its new name. By its old one it stays, and removing `skills.enableSkillCommands` drops the
  `skills` list instead.
- **Setters and files aren't validated.** `setDefaultThinkingLevel("bogus")` was stored without an error. The package
  ships `schemas/settings.schema.json`, with a schema each for `models.json` and `mcp.json`. Its `exports` don't include
  them, so read them from `getPackageDir()`. `Compile` from `typebox/schema` took all three and found wrong values. The
  one for `settings.json` allows unknown keys, and the one for `mcp.json` doesn't.
- **Errors only show up in `drainErrors()`.** While another process held Pi's lock, `settings.json.lock`, a setter
  blocked the thread for 180 ms, `flush()` resolved, and the file was unchanged.
- **With a `settings.json` that can't be parsed or is locked, a session starts with Pi's defaults**, without the
  extensions that the file names. `createAgentSessionServices()` leaves that out of its `diagnostics`, so the host looks
  into `drainErrors()` itself. A setter then changes only the memory and not the file.
- **Pi takes an empty `settings.json` for a missing one**, and `drainErrors()` stays empty. Its setters empty the file
  before they write it, so a write that fails or is killed can leave it empty.
- **`applyOverrides()` doesn't last.** `createAgentSessionServices()` reloads the settings, which drops what was applied
  before it. Applied between that call and `createAgentSessionFromServices()`, overrides worked until the next setter,
  including one that Pi calls itself.
- **`SettingsManager.fromStorage()` can lay other settings over `settings.json` without changing the file**, which is
  how the host applies the app's profile ([0021](../adr/0021-lay-the-apps-profile-over-pis-settings.md)). It takes an
  object with `withLock(scope, fn)`, which calls `fn` with the text of the settings. `fn` returns `undefined` for a read
  and the new text for a write. `reload()` calls it again, so a store can also change settings during a run. Pi has no
  option for this, and closed a request for defaults below the user's settings as not planned
  ([#12650](https://github.com/earendil-works/pi/issues/12650)).
- **An empty `defaultTools` is lost when Pi merges two layers.** Alone, it turns all built-in tools off. Over another
  list it changes nothing, and under `["+grep"]` it counts as not set, so the result is the four default tools and
  `grep`. Pi does this with a user's and a folder's settings, and closed a request to change it as not planned
  ([#10478](https://github.com/earendil-works/pi/issues/10478)). `["read", "-read"]` also leaves no tool, and lasts.

## What reaches a session

Pi watches none of these files. The host opens a session again for each run
([0018](../adr/0018-queue-prompts-in-pi.md)), so a changed file counts from the next run on, except where a stored
session has its own value.

- **A continued session keeps its model, thinking level and active tools**, whatever `defaultModel`,
  `defaultThinkingLevel` and `defaultTools` say by then. Only a new session takes those.
- **A default model that the machine can't use is replaced without a word.** With a `defaultModel` of a provider that
  wasn't signed in, or one that didn't exist, a new session ran with another model that was available.
  `modelFallbackMessage` and the services' `diagnostics` were empty.
- **30 of the 76 settings have an effect in this host** (read, by who calls each getter). 37 belong to Pi's terminal UI.
  Eight others have none: `httpProxy`, `sessionDir`, `defaultProjectTrust` and `enabledModels` are read only by the CLI;
  `codemode.mode` and `codemode.inlineBudget` need an extension that the host doesn't load; and the host never
  summarizes a branch or expands prompt templates, which leaves `branchSummary.reserveTokens` and `prompts`. The last
  one, `steeringMode`, only matters when an extension steers the session.
- **Pi can take over 14 of the 30 during a run, with `session.settingsManager.reload()`.** In the host that changes
  nothing, because its store is a snapshot from the start of the run. The 14 are all of `compaction`, `retry.enabled`,
  `retry.maxRetries`, `retry.baseDelayMs`, `retry.maxAgentDelayMs`, `retry.provider.timeoutMs`,
  `retry.provider.maxRetries`, `httpIdleTimeoutMs`, `websocketConnectTimeoutMs`, `images.blockImages` and
  `cacheWarming`. The next request of the run used both new `retry.provider` values. That Pi reads the others again on
  each use was read.
- **Six more have a counterpart on the running session.** `setModel()`, `setThinkingLevel()` and
  `setActiveToolsByName()` changed the next request of the same run. They stand in for `defaultProvider`,
  `defaultModel`, `defaultThinkingLevel`, `modelThinkingLevels` and `defaultTools`. For `followUpMode`,
  `session.agent.followUpMode` can be assigned.
- **The other ten wait for the next run.** `transport`, `thinkingBudgets` and `retry.provider.maxRetryDelayMs` are fixed
  when a run starts. `shellPath`, `shellCommandPrefix`, `images.autoResize` for the `read` tool, `npmCommand`,
  `packages`, `extensions` and `skills` need `session.reload()`, which throws during a run.
- **Some session methods also change `settings.json`**, though not in the host, whose store ignores writes.
  `setSteeringMode()`, `setFollowUpMode()`, `setAutoCompactionEnabled()`, `setAutoRetryEnabled()` and
  `setCacheWarmingMode()` store their value for every session of the user. `setModel()` and `setThinkingLevel()` do so
  only with `persist: true`, and otherwise store it in the session.
- **`createAgentSessionFromServices()` takes `model`, `thinkingLevel` and `tools` for one session**, without touching
  the settings. `tools: ["+grep"]` added to the default tools. `modelRuntime.getAvailable()` lists the models to choose
  from, and `getAvailableThinkingLevels()` the levels of the session's model.
- **A package that is missing is installed while a session starts** (read in `dist/core/package-manager.js`), so the
  first start after a change to `packages` takes as long as npm or git do. `PI_OFFLINE` turns that off.

## The other files

- **`models.json`**: no function writes it. `modelRuntime.refresh({ allowNetwork: false })` loaded a new model into a
  runtime that was in use, and `getError()` had the message for a broken file.
- **`auth.json`**: `ModelRuntime` has `login()`, `logout()` and `listCredentials()`
  ([signing in](pi-sdk.md)).
- **`trust.json`**: `ProjectTrustStore.set()` is exported and worked.
- **`mcp.json`**: Pi has functions that add, change and remove a server, but doesn't export them
  (`dist/extensions/mcp/config.d.ts`). The host loads no MCP extension, so the file has no effect here, and neither has
  `+codemode` in `defaultTools`.
- **Packages**: `DefaultPackageManager` is exported, and its `installAndPersist()` and `removeAndPersist()` also change
  `settings.json` (read).
- **`AGENTS.md`, `SYSTEM.md`, `APPEND_SYSTEM.md`, `skills/` and `extensions/`** are plain files without functions of
  their own.
