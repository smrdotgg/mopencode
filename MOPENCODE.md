# MOpenCode

`mopencode` is a personal, public fork of [anomalyco/opencode](https://github.com/anomalyco/opencode)
for day-to-day use. It keeps upstream OpenCode intact and adds two things:

1. A session sidebar modeled on the [T3 Code](https://github.com/pingdotgg/t3code) sidebar,
   in both the desktop/web permanent left rail and the terminal TUI: pinned, active, working,
   snoozed and settled (archived) sessions, with status indicators, snooze presets, manual pin
   order, unread completion markers and mark-unread.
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
- runs typechecks for `packages/app`, `packages/tui` and `packages/cli`, the web/desktop T3 sidebar
  model tests, the focused T3 sidebar Playwright suite, and the TUI sidebar and updater tests;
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

## Desktop and web session sidebar

The primary sidebar is the permanent left rail in the browser-served web app and in the desktop
app, which shares `packages/app`. The TUI adaptation below is a separate surface: it keeps the
same semantics but lives in a terminal dialog.

### Where it is served

`mopencode serve` serves `packages/app/dist` through the embedded CLI assets
(`packages/cli/src/services/web-ui.ts`, `packages/cli/src/app-assets.ts`). Building the CLI from
this checkout therefore changes the web URL, not only Electron. For local browser verification:

```bash
bun run --cwd packages/app build
OPENCODE_VERSION=2.4.3-mopencode.1 bun run packages/cli/script/build.ts --single --skip-install
XDG_DATA_HOME=/tmp/mopencode-data XDG_CONFIG_HOME=/tmp/mopencode-config \
  XDG_STATE_HOME=/tmp/mopencode-state \
  packages/cli/dist/cli-linux-x64/bin/mopencode serve --port 4196
# open http://127.0.0.1:4196/
```

Use the server password printed on startup for HTTP Basic auth (`opencode:<password>`). Fresh browser
settings use the vertical session layout, so the rail is the default. A saved
`appearance.tabLayout: "horizontal"` keeps the Top tab strip, and
`general.sidebarOrganize: "tabs"` keeps the plain vertical strip. On phones the layout still uses the
mobile drawer.

### How it is selected

The fork adds `sidebarOrganize: "sessions"` and makes it the default. The previous `"list"`
setting is read as `"sessions"`, so existing installs get the T3 rail without changing a setting.
`"tabs"` keeps the plain vertical tab strip; `customize`, `recent`, `consolidated` and `inbox`
remain available where upstream offers them. The permanent Home, Search sessions, Automations and
New session actions are unchanged; the T3 list replaces only the session content below them.

### What the rail does

- **Pinned** — a new pin goes on top (T3), rows drag to reorder, and the same pins are shared with
  the Recent layout. Moving a pin is undoable.
- **Active** — T3's fractional manual order keys, in both Working modes: an unarranged row keeps
  its implied newest-first key, and a dragged or moved row stays where it was put while Working is
  shown. A reopened row is anchored at its un-settle time; implied order keys survive restarts.
- **Working** — sessions whose own or child status is running, ordered by recent activity, with a
  two-second exit grace before a stopped run returns to Active. It docks directly above Settled,
  keeps a count badge readable while collapsed, and always keeps the open session visible.
- **Snoozed** — 1 hour, 3 hours, this evening, tomorrow, next week, indefinitely, or a custom
  duration/date and time. Rows show a compact wake label. A new question, approval, failure or
  user message from another client ends a snooze early and shows Woke until the row is visited.
- **Settled** — native OpenCode archive, newest first, paged 10 at a time and 25 more per step. It
  is the bottom-most shelf, directly below Working. Settling clears pins, snoozes and manual order;
  un-settling anchors the row above saved Active order. Both are undoable.
- **Bottom dock** — Working and Settled, plus Snoozed when it has rows, live in a bottom-anchored
  dock below Recents instead of at the end of the Recents scroll content. Each shelf expands upward
  above its own header; open shelves share at most half the rail, scroll long lists internally, and
  keep Working directly above Settled. Recents keeps the other half at normal and short heights.
- **Drafts** — open composer drafts stay reachable above the session sections with their discard
  action.
- **Drag and drop** — Pinned and Active reorder by pointer with the same fractional order keys as
  the menus. A drop onto Pinned pins (and wakes or un-settles first when needed), a drop onto
  Settled archives, and a drop onto Active unpins, wakes or un-settles. The zero-height boundaries
  above Pinned and Active and the Settled header are drop targets, so a row can move between
  sections without opening its menu.
- **Settle toggle and multi-select** — Ctrl-click settles a row, or un-settles a settled row back
  into Active at its un-settle anchor; the rest of the gesture never navigates, opens the row menu
  or changes the selection. Cmd/Alt-click adds or removes a row and starts from the open row;
  Shift-click or Shift-pointer-sweep adds a visible range; a row action press-and-drag such as
  Settle, Un-settle or Wake applies that action across the same-section range. The selection bar
  bulk-pins, unpins, settles, un-settles, snoozes, wakes, marks read and undoes the whole batch.
  A plain click still navigates and clears the selection.
- **Project scope** — the permanent header picks one or more projects from the real server project
  list. A row menu filters to that row's project or shows all projects. A single-project scope is
  also sent to `session.list` as `project`, so a project whose sessions are older than the loaded
  page still appears; multi-project scopes filter the loaded pages locally.
- **Row content and previews** — rows show the project icon and name, the session title, the
  provider/model reference, the remote environment label when more than one server is visible, and
  the native status/time slot. A 500 ms hover preview adds the project, Location branch, environment
  and model, last activity and directory. Double-click renames through the shared dialog.
- **File drops** — dropping files on a row opens that session, writes the files through the native
  upload API and places them in that session's composer, so the drop uses the same attachment path
  as the composer rather than a separate drop store.
- **Status** — approval, input, working, failed, done (green completion dot), woke and ready. The
  rail reads native `session.status`, session family activity, permissions/forms,
  `time.idle`, `time.viewed`, `outcome` and the notification store. Opening a row advances the
  server's viewed watermark, so watched work never leaves a Done badge.
- **Search** — title search through the server's `session.list` filter, including settled
  sessions, with 50-row pages. The rail search is local to the rail; the existing global Search
  sessions action still opens the command palette.
- **Actions** — pin/unpin, snooze, wake, settle/unsettle, rename, mark read/unread, copy path,
  copy session ID/title/project ID, open, close tab and delete. Rename uses the shared dialog;
  deleting uses the native two-step dialog. Pin, snooze, wake, settle and un-settle offer Undo.
- **Empty and failure states** — no sessions, no search results, search failure/retry, and loading.
- **Keyboard, focus and direction** — rows are Tab stops with an inset focus ring, Enter/Space
  opens, F2 renames, the existing `mod+1`–`9`, `alt+up/down` and unread-step shortcuts work over
  the visible rows, the row menu is keyboard reachable, and layout uses logical CSS so RTL mirrors
  the rail.

Session pin order is stored in `opencode.global.dat:sidebar.recent` (shared with Recent).
Snoozes, visit watermarks, early wakes, manual Active order, un-settle anchors, the Working
section preference and shelf expansion live in `opencode.global.dat:sidebar.t3`. Both are local to
the browser profile/window origin; OpenCode's `Session.Info` has no server-side pin, snooze or
order fields, so they do not sync between machines or clients.

### Desktop T3 audit: deliberate differences

The port was checked against T3's `apps/web/src/components/Sidebar.tsx`, `Sidebar.logic.ts`,
`sidebar/*`, `threadActionMenu.logic.ts` and the `client-runtime` sidebar state, not from memory.

- **Server-side thread state.** T3 stores pins, snoozes, settled overrides, visits and manual
  order on the server. `Session.Info` in this repo exposes none of those fields, so the rail keeps
  them client-local. Settle maps to the native, global archive state instead of a sidebar-only
  override; archive is therefore visible in every OpenCode client.
- **Configurable snooze presets.** T3 reads the preset list from server settings. OpenCode has no
  per-server snooze settings, so the rail uses T3's default set (1 hour, 3 hours, this evening,
  tomorrow, next week, indefinitely) plus a custom duration or date and time.
- **Thread-message search.** OpenCode has an internal session search but no public HTTP endpoint.
  The rail searches titles (including settled sessions) and pages those results. Adding content
  search would require protocol, server and generated-client work.
- **Inline rename and hover previews.** Rename opens the shared dialog (F2, double-click or the
  menu) instead of T3's contenteditable title. The hover preview is a lightweight overlay built
  from real session, project and Location data; T3's host-pressure, terminal-status and per-row
  runtime-error lines have no corresponding OpenCode session fields.
- **Cross-section drag and pointer sweeps.** Pinned and Active reorder by pointer, Pinned,
  Settled and Active accept cross-section drops, and row action buttons sweep a same-section range.
  T3 also drags a multi-selection as one unit and projects an optimistic server placement while the
  request is in flight; this rail keeps the per-row move and the native archive response because
  OpenCode has no batch placement endpoint.
- **Project scope, folders and project pinning.** The permanent header filters by real project IDs,
  a row can filter to its own project, and a single-project scope is passed to `session.list` as
  `project`. Multi-project scope filters the loaded pages locally because that query accepts one
  project ID. T3's collapsible project folders and project pinning remain the opt-in Labs "Boring
  sidebar" layout; OpenCode already scopes the server list per window and Home per project.
- **Draft threads, guest sharing, connecting/reconnecting/offline row states, Plan Ready, usage
  limit, turn-into-project, PR badges and terminal splits.** OpenCode has no corresponding session
  field: it has one home composer, no guest links, app-wide connection state, no durable actionable
  plan flag, provider limits on the open session rather than a row status, and no PR object on a
  session. The row does show the real project, environment, Location branch in the preview, and
  provider/model reference; it does not invent T3's PR, provider-specific or host-pressure badges.
- **Auto-settle and a separate Archive action.** There is one OpenCode archive state; a distinct
  sidebar-only settle or automatic settling would need new server semantics.
- **Copy-thread and branch copy.** Sessions are not branches, so branch copy is inapplicable; the
  rail copies the path, ID, title and project ID. Find-in-thread stays the session screen's native
  `session.search` command: the rail navigates to the session and invokes it rather than opening a
  second search implementation.
- **Delete undo.** Deleting clears the transcript and the API has no restore endpoint. Pin, snooze,
  wake, settle and un-settle are reversible.

### Tests

```bash
bun run --cwd packages/app typecheck
bun run --cwd packages/app test:unit -- src/shell/titlebar/t3-sidebar/model.test.ts
(cd packages/app && PLAYWRIGHT_PORT=4310 bun run test:e2e:built -- e2e/regression/t3-sidebar.spec.ts)
```

The e2e spec mounts the real app on the Windows desktop fixture, mocks the server, and checks the
permanent rail's default layout, sections, statuses, search, paging refresh, pin persistence,
snooze/wake, settle/un-settle and Undo, the stale-reconcile archive race, approval snooze refusal,
native row actions, manual Active and pinned drag ordering, the bottom dock order and sticky
behavior, capped upward expansion at normal and short heights, the collapsed Working count,
cross-section drops, project query and scope persistence, modified-click/Shift selection and
pointer/action sweeps, bulk pin/unpin and un-archive, file drops, rich row/preview data and
double-click rename.

## Session sidebar in the terminal TUI

Open the session sidebar with `<leader>l` (the existing "Switch session" command). It is a modal
surface because the OpenCode TUI is a single-pane terminal app, not a desktop shell with a
permanent navigation rail. Inside it:

- **Pinned** — pinned sessions in manual order. `ctrl+f` toggles; a new pin goes on top, matching
  T3, and `alt+up`/`alt+down` reorder. Quick-switch slots `<leader>1`-`<leader>9` use the first
  nine pins. Pinning is hidden when upstream session tabs are enabled, matching the previous fork.
- **Active** — T3's two Active modes. With the Working section on (default), Active is ordered by
  the latest return, so a session that finishes, fails or asks for input returns to the top. With
  the Working section off (`ctrl+shift+w`, persisted), Active keeps a manual order: `alt+up` and
  `alt+down` move the selected row, new and reopened sessions sort above the saved order using
  `max(created, unsettledAt)`, and the fractional order keys survive restarts.
- **Working** — sessions whose own or child status is `running`, with a spinner and a collapsed
  shelf header/count. A stopped run stays in Working for T3's two-second exit grace, then returns
  to the top of Active. The route session stays visible while the shelf is collapsed. Empty
  Working and Snoozed headers are hidden.
- **Snoozed** — sessions hidden until a wake time. `ctrl+l` opens the T3 presets (1 hour, 3 hours,
  this evening, tomorrow, next week, indefinitely) plus a custom duration or local date-time.
  `ctrl+shift+l` wakes immediately. A new question, approval, failure or user message wakes a
  snoozed session early; a scheduled wake shows `~` until the session is visited.
- **Settled** — archived sessions, ordered by archive time. `ctrl+o` settles (archives) and clears
  any pin, snooze or manual Active placement; `ctrl+shift+o` un-settles without consuming an unseen
  Done badge and anchors the row in Active at the un-settle time. Settling is disabled while a
  session is working. Every open session is loaded across `session.list` pages, while Settled
  pages in 100-row steps: the header shows `+` when more exist and `ctrl+shift+m` or the
  "Show more settled sessions" row loads the next page.
- **Search** — title search covers settled sessions too, and search result pages grow in 50-row
  steps with `ctrl+shift+m` or the row at the end of the results.
- **Undo and actions** — `ctrl+z` undoes a pin, settle or wake (and the snooze dialog offers Undo
  on its toast). Rename is `ctrl+r`, delete `ctrl+d` with two-press confirmation, mark unread
  `ctrl+shift+u`, regenerate title `ctrl+shift+r`, and `ctrl+shift+c` copies the session path or
  ID.

Indicators follow T3's row semantics, adapted to terminal glyphs:

| State    | Glyph     | Meaning                                            |
| -------- | --------- | -------------------------------------------------- |
| working  | spinner   | session or a child is running                      |
| approval | `!`       | a permission request is waiting                    |
| input    | `?`       | a form/question is waiting                         |
| failed   | `x`       | a failure the user has not opened                  |
| done     | green `●` | a run completed after the last visit               |
| woke     | `~`       | a snooze expired or was raised early, not yet seen |

Status priority is approval, input, failed, working, woke, done. The server's native
`time.idle`, `time.viewed` and `outcome` supply Done/Failed after a TUI restart, while local
events keep the live session responsive. Moving into a session advances a local visit watermark,
so a run you watch never leaves a Done marker. `ctrl+shift+u` marks a completed session unread and
keeps that marker even when another client later advances the server's viewed watermark. Shelf
headers collapse/expand with `enter` on the shelf row or `ctrl+shift+g`.

Snoozes, forced-unread markers, visits, completions, failures, pin order, un-settle anchors,
manual Active order, Working-section preference and shelf state live in the TUI's existing
`session.json` under
OpenCode's state directory, so normal OpenCode data and configuration are untouched. The file
format is backward compatible with the 1.18.11 fork: missing fields default on or empty, and
`pinned` still loads alone.

### T3 sidebar audit and coverage

The port was derived from T3 Code's actual sidebar (`apps/web/src/components/Sidebar.tsx`,
`Sidebar.logic.ts`, `sidebar/*`, `packages/client-runtime/src/state/threadSettled.ts`,
`threadVisits.ts`, `threadInbox.ts`, `threadSort.ts`, `threadActionMenu.logic.ts`), not from memory.

Ported and re-verified against the 2.4.3 data layer:

- section model and ordering: Pinned (manual, new pin on top), Active (recent return, or manual
  order with Working off), Working (send order), Snoozed (soonest wake first), Settled (newest
  settle first);
- T3's Working exit grace and recent-return ordering;
- T3's fractional Active order keys, `max(created, unsettledAt)` anchors, new/reopened placement,
  preserved unseen Done on un-settle, and restart persistence;
- shelf headers with counts and `+` paging hints, collapsed by default, route session kept visible;
- status priority: approval, input, failed, working, woke, done;
- native `outcome`/`idle`/`viewed` completion and failure markers, unseen-completion clearing while
  viewing, forced mark-unread, and wake-after-snooze badges;
- pin/unpin, new pin on top, reorder, quiet pin marker;
- snooze presets, custom snooze, indefinite snooze, early hand-raise waking, wake labels, and
  early waking on a new user message;
- settle/unsettle mapped onto native OpenCode archive, archive disabled while working, T3's
  arrangement clearing on settle, and undo;
- open-session paging across every server page and Settled/search result paging;
- rename, regenerate title, copy path/session ID, delete with two-press confirmation, search
  (including settled sessions), empty state, title/location/time footers;
- keyboard navigation, undo, direct action shortcuts, and mouse row selection;
- scope toggle between the active directory and all projects (`ctrl+a`).

Adapted or not applicable (with reasons):

- **Drag-and-drop reordering and sweeps** — terminals have no pointer drag. `alt+up`/`alt+down`
  reorder Pinned and manual Active, while settle, wake and snooze expose the same section changes
  as row actions. Range selection and pointer sweeps remain out; the TUI acts on the selected row.
- **Hover actions, context menus, submenus, inline rename** — adapted to the DialogSelect action
  bar, a snooze submenu and a rename dialog; hover does not exist in a TUI.
- **Project folders and project pinning** — T3's collapsible folders are the opt-in Labs "Boring
  sidebar" alternate layout, disabled by default. The modal surface keeps the default T3 layout:
  Pinned above, Active, Working/Snoozed/Settled below, with the all-project/current-directory
  scope toggle and project footers. Recreating nested folder navigation in a single dialog would
  add a second navigation model without changing what this TUI can do with a session.
  Project **filtering** is likewise served by the existing current-directory/all-projects scope;
  OpenCode's list query is directory/project scoped, so a third scope would only duplicate it.
- **Turn thread into project** — OpenCode projects are created from the project picker and a
  session's directory cannot be promoted in place through the sidebar route.
- **Draft threads** — OpenCode has one home composer, not session-shaped drafts.
- **Guest sharing / request status / connecting, reconnecting, offline statuses** — the TUI has no
  guest links or per-session environment connections; connection state is app-wide.
- **Plan Ready / actionable proposed plan** — OpenCode's `SessionInfo` carries no actionable-plan
  signal, so the TUI cannot distinguish a review-ready plan from ordinary working output. T3's
  Plan Ready status, Working-shelf exemption and plan action are therefore not representable
  without new protocol state.
- **Usage-limit "limited" status** — OpenCode surfaces provider limits as retry/upsell UI on the
  open session rather than a durable sidebar status.
- **Auto-settle** — T3 settle is a sidebar-only, reversible state. OpenCode archive is a global
  session state that also hides the session in the web/desktop clients, so MOpenCode deliberately
  leaves archiving manual.
- **A separate archive action** — OpenCode has one archive state, so MOpenCode uses it for T3's
  Settle. A second, search-hidden Archive would need new server semantics.
- **Thread-message search** — OpenCode's message search exists inside the server (`SessionSearch`)
  but has no public HTTP endpoint; adding one would touch the protocol, server and generated
  client. The sidebar searches titles (including settled sessions) with paging instead of
  duplicating server indexes in the TUI.
- **Copy thread contents/branch and find-in-thread** — branch copy is inapplicable (sessions are
  not branches), and find-in-thread belongs to the session screen rather than the sidebar. The
  sidebar copies the path and session ID; the session screen copies the transcript.
- **Delete undo** — recreating a deleted session loses its transcript, and the API has no restore
  endpoint. Pin, settle, wake and snooze are reversible and undoable.
- **PR/branch/worktree/model badges, right panel, terminal splits, previews, subagents in the
  sidebar** — there is no PR or branch object on an OpenCode session, and the remaining surfaces
  are separate TUI screens rather than sidebar state.

## Working on the fork

```bash
bun install
bun run --cwd packages/app typecheck
bun run --cwd packages/tui typecheck
bun run --cwd packages/cli typecheck
(cd packages/app && bun test --conditions=browser --isolate --preload ../ui/test/solid-jsx.ts --preload ./happydom.ts src/shell/titlebar/t3-sidebar/model.test.ts)
(cd packages/app && PLAYWRIGHT_PORT=4310 bun run test:e2e:built -- e2e/regression/t3-sidebar.spec.ts)
(cd packages/tui && bun test test/session-sidebar.test.ts test/cli/tui/dialog-session-list.test.tsx test/cli/tui/dialog-session-list-actions.test.tsx)
(cd packages/cli && bun test test/updater-install.test.ts test/install-script.test.ts test/mopencode-workflows.test.ts)
```

The desktop rail lives in `packages/app/src/shell/titlebar/t3-sidebar/` (`view.tsx`, `model.ts`,
`source.ts`, `state.ts`, `status.ts`); `packages/app/src/shell/titlebar/titlebar.tsx` mounts it
when `sidebarOrganize === "sessions"`, and `packages/app/src/settings/model.tsx` supplies the
default and the legacy `list` mapping.

The TUI sidebar model lives in `packages/tui/src/session-sidebar.ts` with tests in
`packages/tui/test/session-sidebar.test.ts`; the dialog is
`packages/tui/src/component/dialog-session-list.tsx`, the snooze picker is
`packages/tui/src/component/dialog-session-snooze.tsx`, and state lives in
`packages/tui/src/context/local.tsx`. Fork naming and the release updater are in
`packages/cli/src/services/updater.ts`, `packages/cli/script/build.ts` and `install`.

## Remaining follow-up

The sidebar migration and release/sync hygiene are complete. One follow-up remains:

- Sync-blocked issue #2 stays open until the integrated fork is released.

## License

MIT, same as OpenCode. Upstream copyright and history are preserved.
