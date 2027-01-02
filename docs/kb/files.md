# Node's file functions

Tried on 2026-12-25 on Linux x64 with Node 22.19.0 and 26.15.0, in small programs that used `node:fs/promises` and
`Buffer`. Where no version is named, both did the same.

## Creating and deleting

- **`rm` with `recursive` also deletes a file.**
- **`mkdir` with `recursive` accepts a directory that exists.** It still fails with `EEXIST` when a file is there, and
  with `ENOTDIR` below a file.
- **`unlink` on a directory fails with `EISDIR`**, which the host reports as `wrongType`. That is Linux's own value:
  POSIX prescribes `EPERM` there ([unlink(2)](https://man7.org/linux/man-pages/man2/unlink.2.html)), which the host would
  report as `permissionDenied`. Nothing was run on macOS.
- **On 26.15.0, `rmSync` with `recursive` can't remove a tree that holds an empty directory of mode 0** (`EACCES`). It
  can on 22.19.0, as `rm` from `node:fs/promises` can on both. A test that makes such a directory has to restore its
  permissions, or remove its temporary folder with `rm`.

## Paths

- **A NUL byte in a path fails with a `TypeError`** that has a `code` like the errors from the file system,
  `ERR_INVALID_ARG_VALUE`. Seen with `readdir`, `readFile`, `writeFile`, `open`, `stat`, `lstat`, `unlink`, `mkdir`,
  `rmdir` and `rm`.
- **With a `/` after its name, `lstat` follows a symlink to a directory**: `lstat('link/')` reports a directory.
- **`rm('link/', {recursive: true})` reports success and leaves everything**: the link, the directory and its contents
  were all still there. `rmdir('link/')` fails with `ENOTDIR`, and with `link/.` both fail with `EINVAL`, which leaves
  the contents too. Tried only with a link and a directory that belonged to the user who ran the program.
- **`rm` with `recursive` accepts a path that ends in `..`**, which `rm -rf` refuses. On `link/..` it deleted everything
  in the parent of the link's target, reported success, and left that parent there, empty.
- **`writeFile('missing/')` fails with `EISDIR`** although nothing is there, and creates nothing.

## Reading and writing

- **Two writes to the same file at once can leave a mix of both.** When a `writeFile` of 200 bytes and one of 120 bytes
  started together, more than half of 2,000 tries left the 120 bytes followed by the last 80 of the 200.
- **A read during a write can return part of a file.** While `writeFile` wrote 5 MiB, `readFile` got nothing, only the
  first bytes, or all of it. With 200 bytes, it got nothing or all of it.
- **A file in `/proc` can be a regular file of size 0 and still have content.** `stat` gave 0 for `/proc/cpuinfo`, and
  `readFile` got 27,699 bytes, so a size check before reading doesn't limit how much such a file returns.
- **The SHA-256 of 2 MiB takes the main thread about 1.4 ms**, so the host computes it there when a write names the
  content that it replaces. With the processor's SHA instructions turned off through `OPENSSL_ia32cap`, it usually took
  5 to 7 ms. Measured on 2027-01-02 with `createHash` on Node 22.19.0 and 26.15.1, on an Intel i5-1240P.

## Contents in base64

- **`Buffer.from(text, "base64")` skips characters that aren't base64** instead of failing: `YW*Jj!` decodes to `abc`.
  The host doesn't check for them, because the app encodes with a library.
- **The length of a base64 text doesn't tell the exact size of its content.** 2 MiB and 2 MiB + 1 byte both take
  2,796,204 characters. `Buffer.byteLength(text, "base64")` tells them apart without decoding, from the length and the
  padding. It counts characters that aren't base64 too: 4 for `YW*Jj!`.

## FIFOs

- **Opening a FIFO blocks one of the few threads that all the file functions share**, 4 by default, until another
  program opens its other end, whether the FIFO is opened for reading or writing. With 3 FIFOs being opened for reading,
  `stat` still answered; with 4, it didn't within a second.
- **The process can't exit by itself in the meantime.** It keeps running after its script has ended, and
  `process.exit()` runs the `exit` handlers and then hangs. SIGTERM still ends a process that has no handler for it.
  With a handler that calls `process.exit()`, the process hung until SIGKILL.
