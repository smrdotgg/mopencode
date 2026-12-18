# OpenCode terminal compiler experiment

These experimental builds target Linux x64 with glibc. Both include the CLI, server and terminal UI. They omit the desktop and web UI.

## Try the releases

Extract each archive in a separate directory. Keep `opencode-scriptc.libnode/` beside `opencode-scriptc`. From the same project directory, run one command at a time.

```sh
/path/to/bun/opencode-bun --standalone
/path/to/scriptc/opencode-scriptc --standalone
```

Use `--standalone` to give each client its own server. Both releases use the same `compare` channel, so default launches can reuse the other build's background server. The channel has a separate default database but still reads your OpenCode configuration. Use the benchmark below for disposable homes.

## What runs where

- **Bun 1.5** uses the `Bun.build` equivalent of `bun compile` with `compile.aot` enabled. This preserves the Solid transform, worker entry points, plugins and native assets. Runtime code loading stays enabled for plugins. The normal OpenCode bytecode build remains available.
- **ScriptC 0.6** compiles the entry point, server cache header logic and printable ASCII width calculation to native code. The rest of OpenCode runs as a bundled JavaScript package in ScriptC's in-process Node 24 runtime. OpenTUI expects Node 26's `node:ffi`, so the bundle maps the subset it needs to Koffi. Unicode, ANSI and control characters use the existing width implementation.

These measurements compare two complete distributions. They include the differences between JS runtimes, module loading and terminal bindings. ScriptC coverage of the native entry excludes code in the Node island. Dynamic plugins, provider-specific integrations and persistent terminals need further compatibility testing.

## Rebuild

Use Bun 1.5.0, Node 24 or newer with npm, Clang, tar and sha256sum. Run from the repository root. Set `SCRIPTC_LINKER` to the Clang executable if it is not on PATH.

```sh
bun install --frozen-lockfile
cd packages/cli
bun run build:compare
cd dist/compare
sha256sum -c SHA256SUMS
```

The individual commands in `packages/cli` are `bun run build:bun-compile` and `bun run build:scriptc`. The comparison command pins matching versions, builds both and produces two archives. The ScriptC dependencies have a separate npm lockfile so ordinary workspace installs skip the compiler and libnode.

## Repeat the comparison

With Python 3 and pexpect installed, run from `packages/cli`.

```sh
python3 script/benchmark-terminal.py --runs 5 \
  dist/compare-bun/cli-linux-x64/bin/opencode-bun \
  dist/compare-scriptc/opencode-scriptc
```

The benchmark starts a fresh server on a random loopback port and checks its PID, authentication, conditional requests and session listing. It attaches a 120 by 32 terminal, types a short string without submitting it, and exits. Each binary has its own temporary home and database. One warmup per build is discarded and the order alternates.

Times are in milliseconds. Server readiness ends at the first authenticated `/api/info` response. TUI startup begins with the server already running and ends when the prompt appears. The other columns measure 30 local keep-alive requests to `/api/info` and time to display the typed string. The benchmark sends no model prompt.
