# MOpenCode

`mopencode` is a personal, public fork of [anomalyco/opencode](https://github.com/anomalyco/opencode)
for day-to-day use. It keeps upstream OpenCode intact and adds two things:

1. A session sidebar modeled on the [T3 Code](https://github.com/pingdotgg/t3code) sidebar:
   pinned, active, working, snoozed and settled (archived) sessions, with status indicators,
   snooze presets, manual pin order, unread completion markers and mark-unread.
2. A self-contained install/release/upgrade path (`mopencode` binary, GitHub Releases under
   `smrdotgg/mopencode`, automated upstream sync).

The executable is `mopencode`, so it can live next to a normal `opencode` install. User
configuration and session data intentionally stay under OpenCode's existing paths
(`~/.config/opencode`, `~/.local/share/opencode`, ...). Only the binary and its install
directory (`~/.mopencode/bin`) are new.

## Current base

The fork tracks the current upstream OpenCode 2.4.3 line (`upstream/dev` at `c3532611c7`)
instead of the original 1.18.11 line. That move changed the architecture the fork builds on:

- the CLI, build scripts and installers live in `packages/cli`;
- the TUI talks to `@opencode/client` and `@opencode/protocol` instead of the removed local
  sync/project/sdk contexts;
- session archive/unarchive is native (`session.update { archived }`), so the previous private
  `unarchive` protocol flag is gone;
- sessions expose `time.idle`, `time.viewed` and `outcome` directly.

The sidebar and fork naming were re-ported onto that layout rather than merged file-by-file.
`dev` keeps the old fork history and the upstream migration merged at `523b1aee41`. Check the
base of any build with:

```bash
git fetch origin dev
git fetch upstream dev
git merge-base origin/dev upstream/dev
```

## Versioning

Fork releases are `<upstream-version>-mopencode.<revision>`, for example
`2.4.3-mopencode.1`. The upstream base stays visible in `mopencode --version`, the Git tag, the
release notes and `mopencode-manifest.json`. The suffix also keeps the fork's tags clear of the
upstream `v<upstream-version>` tags.

- Revisions increment for changes released on the same upstream base.
- Moving to a new upstream version starts that base at revision 1.
- The release workflow reads the upstream base from `git merge-base <dev-head> upstream/dev`; it
  never guesses from the previous fork release.
- A release for an older base is rejected. Release from the current `dev` head only.

The old `v1.18.12`/`v1.18.13` tags predate the 2.4.3 migration, so they are not used to derive
new versions. The next release is `2.4.3-mopencode.1`.

## Install

```bash
curl -fsSL https://raw.githubusercontent.com/smrdotgg/mopencode/dev/install | bash
```

The script downloads `mopencode-<target>.tar.gz` (or `.zip` on Windows) from
`smrdotgg/mopencode` GitHub Releases and installs `~/.mopencode/bin/mopencode`
(`%USERPROFILE%\.mopencode\bin\mopencode.exe` on Windows). It does not use OpenCode's npm registry
packages or `opencode.ai` install/update services.

On Windows, run the installer from Git Bash. The script accepts either archive member name used
by fork releases (`mopencode.exe` currently, `mopencode` in older archives), extracts with
`unzip` or the `tar` bundled with Git for Windows, and removes a stale extensionless copy.
Add `%USERPROFILE%\.mopencode\bin` to your Windows user `PATH` to run `mopencode` from PowerShell
or `cmd`; the script updates the Git Bash profile only.

You can also build from source:

```bash
bun install
OPENCODE_VERSION=2.4.3-mopencode.1 bun run packages/cli/script/build.ts --single --skip-install
./packages/cli/dist/cli-linux-x64/bin/mopencode
```

## Upgrade

```bash
mopencode upgrade                     # latest smrdotgg/mopencode release
mopencode upgrade 2.4.3-mopencode.2   # a specific fork release
```

`mopencode upgrade` resolves `https://api.github.com/repos/smrdotgg/mopencode/releases/latest`
and runs this repository's `install` script. A binary named `mopencode` (or installed in
`~/.mopencode/bin`) always detects the `curl` install method, so ordinary self-upgrades never
consult OpenCode's external release infrastructure. The TUI's update-available prompt uses the
same updater service.

Source and development runs are different. `mopencode upgrade` from a source checkout does not
fall back to npm (or another package manager) and cannot silently install the upstream
`opencode-ai` package. Build and run the binary (`packages/cli/dist/.../bin/mopencode`) or use an
installed release. An explicit `mopencode upgrade <version> --method curl` still uses this fork's
GitHub Releases.

Releases are built by [`.github/workflows/mopencode-release.yml`](.github/workflows/mopencode-release.yml):

- manual dispatch from `dev` releases the current `dev` head;
- a human merge of an upstream-sync pull request reaches `dev` as a normal push, so its `check`
  run triggers a release;
- token-driven sync merges do not create push workflow runs (GitHub suppresses events created by
  `GITHUB_TOKEN`). The sync workflow therefore dispatches the release workflow explicitly with
  the exact merged `dev` SHA; `workflow_dispatch` is exempt from that suppression;
- every path validates the exact release SHA before publishing: `check` (lint/typecheck) and the
  `check-test` release gate (unit tests, Linux/Windows builds, and browser suites on Linux). A failed gate
  skips the build/publish job entirely;
- the workflow refuses to build an older base or publish if `dev` moved during validation or the
  build, so a release always identifies and matches the integrated head it was cut from;
- it builds every advertised target with `packages/cli/script/build.ts`, packages
  `mopencode-<target>.tar.gz` (or `.zip` on Windows), checks each archive contains the expected
  binary, smoke-tests the Linux x64 binary, and publishes the release with
  `mopencode-manifest.json` (fork commit, upstream base commit and version) plus `SHA256SUMS`.

To cut a release by hand from the current `dev` head:

```bash
gh workflow run mopencode-release.yml --repo smrdotgg/mopencode --ref dev
gh run watch --repo smrdotgg/mopencode
```

## Upstream sync

[`.github/workflows/mopencode-upstream-sync.yml`](.github/workflows/mopencode-upstream-sync.yml)
runs daily (and on demand):

- fetches `anomalyco/opencode@dev` and records its commit and version in the pull request;
- merges it into an `upstream-sync` branch;
- runs typechecks for `packages/tui` and `packages/cli` plus the sidebar and updater tests;
- opens or updates a pull request into `dev`, and merges it with a **merge commit** only when the
  merge and validation are clean. It first attempts an immediate merge; if branch protection
  requires auto-merge it waits for the result. The merge commit keeps upstream history as an
  ancestor, so the next daily run reports no upstream commits and becomes a no-op. Squash merges
  would break that convergence and open a no-op sync forever;
- closes a converged sync pull request and a stale `Upstream sync blocked` issue instead of
  leaving stale reports behind;
- reports merge conflicts in an `Upstream sync blocked` issue instead of inventing a resolution.

GitHub does not start push workflows for events created with `GITHUB_TOKEN`, so a token-driven
merge would leave the normal `check` trigger unused. After reading the merged commit, the sync
workflow dispatches `mopencode release` with that exact `dev` SHA. The release workflow validates
that SHA through `check` and `check-test`, checks that it is still the `dev` head, and only then
publishes. A human merge of the same pull request takes the normal `check` → release path. The
existing sync-blocked issue (#2) stays open until the current fork migration is integrated and
released.

## Session sidebar

Open the session sidebar with `<leader>l` (the existing "Switch session" command). It is a modal
surface because the OpenCode TUI is a single-pane terminal app, not a desktop shell with a
permanent navigation rail. Inside it:

- **Pinned** — pinned sessions in manual order. `ctrl+f` toggles; `alt+up`/`alt+down` reorder.
  Quick-switch slots `<leader>1`-`<leader>9` still use the first nine pins. Pinning is hidden when
  upstream session tabs are enabled, matching the previous fork.
- **Active** — unpinned idle sessions, newest first.
- **Working** — sessions whose status is `running` (or still has non-synthetic pending input),
  with a spinner and a collapsed shelf header/count. The route session stays visible while the
  shelf is collapsed.
- **Snoozed** — sessions hidden until a wake time. `ctrl+l` opens the T3 presets (1 hour, 3 hours,
  this evening, tomorrow, next week, indefinitely) plus a custom duration or local date-time.
  `ctrl+shift+l` wakes immediately. A new question, approval or failure wakes a snoozed session
  early; a scheduled wake shows `~` until the session is visited.
- **Settled** — archived sessions, ordered by archive time. `ctrl+o` settles (archives),
  `ctrl+shift+o` un-settles. Settling is disabled while a session is working.

Indicators follow T3's row semantics, adapted to terminal glyphs:

| State    | Glyph     | Meaning                                            |
| -------- | --------- | -------------------------------------------------- |
| working  | spinner   | session is running or has pending input            |
| approval | `!`       | a permission request is waiting                    |
| input    | `?`       | a form/question is waiting                         |
| failed   | `x`       | a failure the user has not opened                  |
| done     | green `●` | a turn completed after the last visit              |
| woke     | `~`       | a snooze expired or was raised early, not yet seen |

Moving into a session advances a local visit watermark while the session is on screen, so a run you
watch never leaves a Done marker. `ctrl+shift+u` marks a completed session unread again. Shelf
headers collapse/expand with `enter` on the shelf row or `ctrl+shift+g`.

Snoozes, visits, completions, failures, pin order and shelf state live in the TUI's existing
`session.json` under OpenCode's state directory, so normal OpenCode data and configuration are
untouched. The file format is backward compatible with the 1.18.11 fork: missing fields default
off, and `pinned` still loads alone.

### T3 sidebar audit and coverage

The port was derived from T3 Code's actual sidebar (`apps/web/src/components/Sidebar.tsx`,
`Sidebar.logic.ts`, `sidebar/*`, `packages/client-runtime/src/state/threadSettled.ts`,
`threadVisits.ts`, `threadInbox.ts`, `threadSort.ts`, `threadActionMenu.logic.ts`), not from memory.

Ported and re-verified against the 2.4.3 data layer:

- section model and ordering: Pinned (manual order), Active (recency), Working, Snoozed
  (soonest wake first), Settled (newest settle first);
- shelf headers with counts, collapsed by default, route session kept visible;
- status priority: approval, input, working, failed, woke, done;
- unseen-completion clearing while viewing, mark unread, and wake-after-snooze badges;
- pin/unpin, reorder, quiet pin marker;
- snooze presets, custom snooze, indefinite snooze, early hand-raise waking, wake labels;
- settle/unsettle mapped onto native OpenCode archive, archive disabled while running;
- rename, delete with two-press confirmation, search (including settled sessions), empty state,
  title/location/time footers;
- keyboard navigation, direct action shortcuts, and mouse row selection;
- scope toggle between the active directory and all projects (`ctrl+a`).

Adapted or not applicable (with reasons):

- **Drag-and-drop pin reordering** — terminals have no pointer drag; `alt+up`/`alt+down` provide the
  same reorder capability without a new protocol.
- **Hover sweep actions, context menus, submenus, inline rename** — adapted to the existing
  DialogSelect action bar and a snooze submenu; hover does not exist in a TUI.
- **Project folders, project filter, pin project, turn thread into project, cross-environment
  grouping** — the OpenCode TUI server is instance/directory-scoped; the web/desktop clients own
  multi-project grouping.
- **Draft threads** — OpenCode has one home composer, not session-shaped drafts.
- **Guest sharing / request status / connecting, reconnecting, offline statuses** — the TUI has no
  guest links and its connection state is app-wide, not per session.
- **Usage-limit "limited" status** — OpenCode surfaces provider limits as retry/upsell UI on the
  open session rather than a durable sidebar status.
- **Auto-settle** — T3 settle is a sidebar-only, reversible state. OpenCode archive is a global
  session state that also hides the session in the web/desktop clients, so MOpenCode deliberately
  leaves archiving manual.
- **PR/branch/worktree/model badges, right panel, terminal splits, previews** — desktop surfaces
  outside the sidebar's own state.
- **Settled-history paging** — the dialog asks for 100 sessions; older archived sessions beyond
  that window are not shown until the limit or a cursor UI changes.

## Working on the fork

```bash
bun install
bun run --cwd packages/tui typecheck
bun run --cwd packages/cli typecheck
(cd packages/tui && bun test test/session-sidebar.test.ts test/cli/tui/dialog-session-list.test.tsx test/cli/tui/dialog-session-list-actions.test.tsx)
(cd packages/cli && bun test test/updater-install.test.ts test/install-script.test.ts test/mopencode-workflows.test.ts)
```

The sidebar model lives in `packages/tui/src/session-sidebar.ts` with tests in
`packages/tui/test/session-sidebar.test.ts`; the dialog is
`packages/tui/src/component/dialog-session-list.tsx`, the snooze picker is
`packages/tui/src/component/dialog-session-snooze.tsx`, and state lives in
`packages/tui/src/context/local.tsx`. Fork naming and the release updater are in
`packages/cli/src/services/updater.ts`, `packages/cli/script/build.ts` and `install`.

## Remaining follow-up

The sidebar migration and release/sync hygiene are complete. These remain:

- A focused sidebar-parity pass (extra sorting/action affordances) after this migration lands.
- Sync-blocked issue #2 stays open until the integrated fork is released.

## License

MIT, same as OpenCode. Upstream copyright and history are preserved.
