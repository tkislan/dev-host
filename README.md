# dev-host

Runs [Pi](https://pi.dev) sessions headless on a machine, controlled from
[Pi Mission Control](https://github.com/tkislan/pi-mission-control). It connects to the app and sends it the branch and
commit of the git checkout it was started in, and the app lists the machine as online. The app can start a Pi session in
that folder with a prompt, send further prompts to any of the folder's sessions, list them, and read what was said and
done in each. A prompt for a working agent waits until the agent has finished. The app can also list, read, write and
delete files and directories on the machine, and change its git checkouts: stage, reject and commit files, pull, push,
switch branches, and use git's stash. For a checkout's current branch, it can read the pull request on GitHub. It can open
terminals too: login shells in the folder that the host was started in. A terminal stays open while nobody looks at it,
until its shell exits or the host stops.

## Start it

It needs Node 22.19 or later, and an API key of the app. Whoever has that key can run any command as the host's user,
and read, change and delete every file that this user can, so keep it in a file outside any checkout:

```sh
mkdir -p ~/.config/dev-host
(umask 077 && cat > ~/.config/dev-host/api-key)
```

Paste the key, press Enter and Ctrl-D, and install the dependencies, in this repository's folder:

```sh
npm ci --omit=dev
```

The git actions need git 2.37 or later, and `timeout` from coreutils, which macOS doesn't have. Reading a pull request
needs GitHub's command line tool [`gh`](https://cli.github.com), installed, and signed in to GitHub by the host's user.

Sessions use the model provider, the default model, the extensions and most other settings that Pi has on the machine.
Pi's `httpProxy` and `sessionDir` settings and its MCP servers don't apply. Pi's variables `PI_CODING_AGENT_DIR` and
`PI_CODING_AGENT_SESSION_DIR` do: set them for the host if you set them for Pi. The host doesn't start with a blank
`PI_CODING_AGENT_SESSION_DIR`. No session starts while an extension fails to load or Pi can't read its `settings.json`,
and an extension that you have changed needs a restart of the host. Sign in to a provider first, as the host's user:
with `/login` in Pi, or with the provider's environment variable, such as `ANTHROPIC_API_KEY`, set for the host.

Then start the program from the checkout that it should report and run sessions in:

```sh
export MISSION_CONTROL_URL=ws://localhost:3000
export MISSION_CONTROL_API_KEY_FILE=~/.config/dev-host/api-key
cd <the checkout>
node <path to dev-host>/src/main.ts
```

`npm start` isn't for this: it runs the program in dev-host's own folder, so the host would report dev-host's checkout.
Outside a git repository, the host reports none, and logs that it found no repository.

The extensions, settings and other resources in the checkout's own `.pi` folder load only after you have trusted the
checkout: start Pi in it and enter `/trust`.

| Variable | Meaning |
|---|---|
| `MISSION_CONTROL_URL` | Required. The app's address, without a path: `wss://…`, or `ws://…` only for `localhost`, `127.0.0.1` and `[::1]` |
| `MISSION_CONTROL_API_KEY_FILE` | Required. Path of the file that holds the API key |
| `DEV_HOST_LOG_LEVEL` | Optional. The least severe level that is logged: `debug`, `info`, `warn` or `error`. `info` when it isn't set |
| `DEV_HOST_NAME` | Optional. The name the app lists this machine under, made only of `a`-`z`, `0`-`9`, `-` and `_`. The machine's hostname when it isn't set, so set it when the hostname has other characters, such as a dot or an uppercase letter. Two hosts on one machine each need their own |

When the connection fails, or the app doesn't confirm the registration within 10 seconds, it tries again 5 seconds
later. Ctrl-C or SIGTERM stops it. That ends the running sessions and the open terminals, drops the prompts that
still wait in the sessions, and interrupts running git actions, as Ctrl-C does in a terminal. It also stops a `gh` that
is still reading a pull request.

The host logs to stdout, errors included, one JSON object per line with `time`, `level` and `message`. It keeps running
when the program that reads the log ends. Closing the terminal it runs in stops it.
