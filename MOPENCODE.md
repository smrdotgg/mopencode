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

The fork now tracks the current upstream OpenCode 2.4.3 line (`upstream/dev` at `c3532611c7`)
instead of the original 1.18.11 line. That move changed the architecture the fork builds on:

- the CLI, build scripts and installers live in `packages/cli`;
- the TUI talks to `@opencode/client` and `@opencode/protocol` instead of the removed local
  sync/project/sdk contexts;
- session archive/unarchive is native (`session.update { archived }`), so the previous private
  `unarchive` protocol flag is gone;
- sessions expose `time.idle`, `time.viewed` and `outcome` directly.

The sidebar and fork naming were re-ported onto that layout rather than merged file-by-file.
`dev` still contains the old merge history; this migration lives on `current-upstream` until it
is reviewed and integrated.

## Install

```bash
curl -fsSL https://raw.githubusercontent.com/smrdotgg/mopencode/dev/install | bash
```

The script downloads `mopencode-<target>.tar.gz` (or `.zip` on Windows) from
`smrdotgg/mopencode` GitHub Releases and installs `~/.mopencode/bin/mopencode`. It does not use
OpenCode's npm registry packages or `opencode.ai` install/update services.

You can also build from source:

```bash
bun install
OPENCODE_VERSION=2.4.3-mopencode.1 bun run packages/cli/script/build.ts --single --skip-install
./packages/cli/dist/cli-linux-x64/bin/mopencode
```

## Upgrade

```bash
mopencode upgrade            # latest smrdotgg/mopencode release
mopencode upgrade 2.4.3      # a specific release
```

`mopencode upgrade` resolves `https://api.github.com/repos/smrdotgg/mopencode/releases/latest`
and runs this repository's `install` script. A binary named `mopencode` (or installed in
`~/.mopencode/bin`) always detects the `curl` install method, so ordinary self-upgrades never
consult OpenCode's external release infrastructure. The TUI's update-available prompt uses the
same updater service.

Releases are built by [`.github/workflows/mopencode-release.yml`](.github/workflows/mopencode-release.yml)
on manual dispatch or on a `v*` tag. The workflow computes the next patch version, builds every
platform with `packages/cli/script/build.ts`, packages `mopencode-<target>` archives, smoke-tests
the Linux x64 binary, and publishes the draft release.

## Upstream sync

[`.github/workflows/mopencode-upstream-sync.yml`](.github/workflows/mopencode-upstream-sync.yml)
runs daily (and on demand):

- fetches `anomalyco/opencode@dev`;
- merges it into an `upstream-sync` branch;
- runs typechecks for `packages/tui` and `packages/cli` plus the sidebar and updater tests;
- opens or updates a pull request into `dev`, and enables squash auto-merge only when the merge and
  validation are clean;
- reports merge conflicts in an `Upstream sync blocked` issue instead of inventing a resolution.

The existing sync-blocked issue (#2) stays open until this migration is integrated and released.

## Session sidebar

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
bun run --cwd packages/tui typecheck
bun run --cwd packages/cli typecheck
(cd packages/tui && bun test test/session-sidebar.test.ts test/cli/tui/dialog-session-list.test.tsx test/cli/tui/dialog-session-list-actions.test.tsx)
(cd packages/cli && bun test test/updater-install.test.ts)
```

The sidebar model lives in `packages/tui/src/session-sidebar.ts` with tests in
`packages/tui/test/session-sidebar.test.ts`; the dialog is
`packages/tui/src/component/dialog-session-list.tsx`, the snooze picker is
`packages/tui/src/component/dialog-session-snooze.tsx`, and state lives in
`packages/tui/src/context/local.tsx`. Fork naming and the release updater are in
`packages/cli/src/services/updater.ts`, `packages/cli/script/build.ts` and `install`.

## Remaining follow-up

Migration scope is complete, but these are intentionally left for later workers:

- Windows installer details and archive handling (the old pre-2.4 workflow was never exercised
  on Windows).
- Release/sync hygiene: `packages/cli/script/pack.ts`, npm package names and the upstream
  `release.yml` still describe upstream distribution. Only the fork's
  `mopencode-release.yml`/`mopencode-upstream-sync.yml` paths were migrated here.
- Sync-blocked issue #2 stays open until the integrated fork is released.

## License

MIT, same as OpenCode. Upstream copyright and history are preserved.
