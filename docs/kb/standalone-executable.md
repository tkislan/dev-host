# Packing the host with its own Node

Tried on 2026-12-26 on Linux x64, in Ubuntu 24.04 containers without Node, with Pi's SDK 1.12.0 packed in. Node was
26.15.1 and Bun 1.5.0, except where another version is named. The host doesn't do this
([0012](../adr/0012-ship-no-standalone-executable-for-now.md)).

In every variant the host connected, sent its git status and did file operations, a Pi session ran a `bash` command, and
a TypeScript extension from the disk could import Pi's SDK. They differed in this:

| | Node's `--build-sea` | esbuild, then `--build-sea` | `bun build --compile` | Archive with `node` |
|---|---|---|---|---|
| `pi-subagents` 0.90.0 in the background, its default | refused | refused | started a second host, and hung | worked |
| Pi's `codemode` tool | failed | worked | worked | worked |
| Size, and with gzip | 233 MB, 70 MB | 172 MB, 67 MB | 203 MB, 102 MB | 289 MB, 83 MB |
| Start with the SDK loaded | 0.7 s | 0.3 s | 0.3 s | 0.5 s |

- **`process.execPath` is the executable, not a `node`.** Starting it with a script's path runs the host again and
  ignores the script. `pi-subagents` therefore looks for `node` on the `PATH`, which such a machine doesn't have.
- **Node's `--build-sea` with `useVfs` and `assets`** runs `.ts` files and loads native libraries from inside.
  - It needs Node 26.9.0. 26.8.2 built a file without an error, and it failed to start with
    `No such built-in module: ./src/main.ts`.
  - With all files of Pi's SDK, the build fails with `found more than one occurrence of sentinel`, because
    `@types/node/sea.d.ts` contains the text that Node searches for. Leaving out type declarations and source maps
    helped.
  - Worker threads don't see the embedded files, so `codemode` failed.
  - `vfsArchive`, one ZIP instead of `assets`, fixed both from 26.15.1 on, but the start took 4.9 seconds.
- **A bundler needs lists kept by hand**: Pi's SDK reads files from its own folder, and starts workers by path. A
  forgotten file fails only when someone uses it.
- **Pi's own releases use Bun**, as an archive with files beside the program, where the SDK looks for them.
- **An archive that is replaced while the host runs** breaks what the host hasn't loaded yet: `codemode` failed until a
  restart.
- **Node needs `libatomic`**, which Ubuntu 24.04's server images don't have. The package is `libatomic1`.
