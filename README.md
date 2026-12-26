# dev-host

Runs [Pi](https://pi.dev) sessions headless on a machine, controlled from
[Pi Mission Control](https://github.com/tkislan/pi-mission-control). For now it runs no sessions. It connects to the
app and sends it the branch and commit of the git checkout it was started in, and the app lists the machine as online.
The app can also list, read, write and delete files and directories on the machine.

## Start it

It needs Node 22.19 or later, and an API key of the app. Whoever has that key can read, change and delete every file
that the host's user can, so keep it in a file outside any checkout:

```sh
mkdir -p ~/.config/dev-host
(umask 077 && cat > ~/.config/dev-host/api-key)
```

Paste the key, press Enter and Ctrl-D, and install the dependencies, in this repository's folder:

```sh
npm ci --omit=dev
```

Then start the program from the checkout that it should report:

```sh
export MISSION_CONTROL_URL=ws://localhost:3000
export MISSION_CONTROL_API_KEY_FILE=~/.config/dev-host/api-key
cd <the checkout>
node <path to dev-host>/src/main.ts
```

`npm start` isn't for this: it runs the program in dev-host's own folder, so the host would report dev-host's checkout.
Outside a git repository, the host reports none, and logs that it found no repository.

| Variable | Meaning |
|---|---|
| `MISSION_CONTROL_URL` | Required. The app's address, without a path: `wss://…`, or `ws://…` only for `localhost`, `127.0.0.1` and `[::1]` |
| `MISSION_CONTROL_API_KEY_FILE` | Required. Path of the file that holds the API key |
| `DEV_HOST_LOG_LEVEL` | Optional. The least severe level that is logged: `debug`, `info`, `warn` or `error`. `info` when it isn't set |
| `DEV_HOST_NAME` | Optional. The name the app lists this machine under. The machine's hostname when it isn't set. Two hosts on one machine each need their own |

When the connection fails, or the app doesn't confirm the registration within 10 seconds, it tries again 5 seconds
later. Ctrl-C or SIGTERM stops it.

The host logs to stdout, errors included, one JSON object per line with `time`, `level` and `message`. It keeps running
when the program that reads the log ends. Closing the terminal it runs in stops it.
