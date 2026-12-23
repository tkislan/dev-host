# dev-host

Runs [Pi](https://pi.dev) sessions headless on a machine, controlled from
[Pi Mission Control](https://github.com/tkislan/pi-mission-control). For now it only connects to the app, which then
lists the machine as online.

## Start it

It needs Node 22.19 or later, and an API key of the app in a file outside any checkout:

```sh
mkdir -p ~/.config/dev-host
(umask 077 && cat > ~/.config/dev-host/api-key)
```

Paste the key, press Enter and Ctrl-D, and start the program:

```sh
export MISSION_CONTROL_URL=ws://localhost:3000
export MISSION_CONTROL_API_KEY_FILE=~/.config/dev-host/api-key
npm start
```

| Variable | Meaning |
|---|---|
| `MISSION_CONTROL_URL` | Required. The app's address, without a path: `wss://…`, or `ws://…` only for `localhost`, `127.0.0.1` and `[::1]` |
| `MISSION_CONTROL_API_KEY_FILE` | Required. Path of the file that holds the API key |
| `DEV_HOST_NAME` | Optional. The name the app lists this machine under. The machine's hostname when it isn't set |

When the connection fails, it tries again every 5 seconds. Ctrl-C or SIGTERM stops it.
