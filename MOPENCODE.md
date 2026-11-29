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

## Install

```bash
curl -fsSL https://raw.githubusercontent.com/smrdotgg/mopencode/dev/install | bash
```

The script downloads a release from `smrdotgg/mopencode` and installs `~/.mopencode/bin/mopencode`.
You can also build from source:

```bash
bun install
bun run packages/opencode/script/build.ts --single
./packages/opencode/dist/mopencode-<platform>/bin/mopencode
```

## Upgrade

```bash
mopencode upgrade            # latest smrdotgg/mopencode release
mopencode upgrade 1.19.0     # a specific release
```

`mopencode upgrade` reads `https://api.github.com/repos/smrdotgg/mopencode/releases/latest` and
runs this repository's `install` script. It never consults OpenCode's external release
infrastructure. The TUI's update-available prompt uses the same source.

Releases are built by [`.github/workflows/mopencode-release.yml`](.github/workflows/mopencode-release.yml)
on manual dispatch or on a `v*` tag. The workflow computes the next patch version, builds every
platform with `packages/opencode/script/build.ts`, smoke-tests the Linux x64 binary, and publishes
the draft release.

## Upstream sync

[`.github/workflows/mopencode-upstream-sync.yml`](.github/workflows/mopencode-upstream-sync.yml)
runs daily (and on demand):

- fetches `anomalyco/opencode@dev`;
- merges it into an `upstream-sync` branch;
- runs typechecks for `packages/tui` and `packages/opencode` plus the sidebar and installation tests;
- opens or updates a pull request into `dev`, and enables squash auto-merge only when the merge and
  validation are clean;
- reports merge conflicts in an `Upstream sync blocked` issue instead of inventing a resolution.

## Session sidebar

Open the session sidebar with `<leader>l` (the existing "Switch session" command). It is a modal
surface because the OpenCode TUI is a single-pane terminal app, not a desktop shell with a
permanent navigation rail. Inside it:

- **Pinned** — pinned sessions in manual order. `ctrl+f` toggles; `alt+up`/`alt+down` reorder.
  Quick-switch slots `<leader>1`-`<leader>9` still use the first nine pins.
- **Active** — unpinned idle sessions, newest first.
- **Working** — sessions whose status is `busy` or `retry`, with a spinner and a collapsed shelf
  header/count like T3's Working shelf.
- **Snoozed** — sessions hidden until a wake time. `ctrl+l` opens the T3 presets (1 hour, 3 hours,
  this evening, tomorrow, next week, indefinitely) plus a custom duration or local date-time.
  `ctrl+shift+l` wakes immediately. A new question, approval or failure wakes a snoozed session
  early; a scheduled wake shows `~` until the session is visited.
- **Settled** — archived sessions, ordered by archive time. `ctrl+o` settles (archives),
  `ctrl+shift+o` un-settles. Settling is disabled while a session is working.

Indicators follow T3's row semantics, adapted to terminal glyphs:

| State | Glyph | Meaning |
| --- | --- | --- |
| working | spinner | session is busy or retrying |
| approval | `!` | a permission request is waiting |
| input | `?` | a question is waiting |
| failed | `x` | a failure the user has not opened |
| done | green `●` | a turn completed after the last visit |
| woke | `~` | a snooze expired or was raised early, not yet seen |

Moving into a session advances a local visit watermark while the session is on screen, so a run you
watch never leaves a Done marker. `ctrl+shift+u` marks a completed session unread again. Shelf
headers collapse/expand with `enter` on the shelf row or `ctrl+shift+g`.

Snoozes, visits, completions, failures, pin order and shelf state live in the TUI's existing
`session.json` under OpenCode's state directory, so normal OpenCode data and configuration are
untouched.

### T3 sidebar audit and coverage

The port was derived from T3 Code's actual sidebar (`apps/web/src/components/Sidebar.tsx`,
`Sidebar.logic.ts`, `sidebar/*`, `packages/client-runtime/src/state/threadSettled.ts`,
`threadVisits.ts`, `threadInbox.ts`, `threadSort.ts`, `threadActionMenu.logic.ts`), not from memory.

Ported:

- section model and ordering: Pinned (manual order), Active (recency), Working, Snoozed
  (soonest wake first), Settled (newest settle first);
- shelf headers with counts, collapsed by default, route session kept visible;
- status priority: approval, input, working, failed, woke, done;
- unseen-completion clearing while viewing, mark unread, and wake-after-snooze badges;
- pin/unpin, reorder, quiet pin marker;
- snooze presets, custom snooze, indefinite snooze, early hand-raise waking, wake labels;
- settle/unsettle mapped onto OpenCode archive, archive disabled while running;
- rename, delete with two-press confirmation, search, empty state, title/location/time footers;
- keyboard navigation, direct action shortcuts, and mouse row selection.

Adapted or not applicable (with reasons):

- **Drag-and-drop pin reordering** — terminals have no pointer drag; `alt+up`/`alt+down` provide the
  same reorder capability without a new protocol.
- **Hover sweep actions, context menus, submenus, inline rename** — adapted to the existing
  DialogSelect action bar and a snooze submenu; hover does not exist in a TUI.
- **Project folders, project filter, pin project, turn thread into project, cross-environment
  grouping** — the OpenCode TUI server is instance/directory-scoped; there is no multi-project
  session shell inside the TUI (the web/desktop clients own projects). Sessions here are already
  scoped to the open project.
- **Draft threads** — OpenCode has one home composer, not session-shaped drafts. There is nothing
  in the TUI session model to pin, snooze or display.
- **Guest sharing / request status / connecting, reconnecting, offline statuses** — the OpenCode TUI
  has no guest links and its connection state is app-wide, not per session.
- **Usage-limit "limited" status** — OpenCode surfaces provider limits as retry/upsell UI on the
  open session rather than a durable sidebar status.
- **Auto-settle** — T3 settle is a sidebar-only, reversible state. OpenCode archive is a global
  session state that also hides the session in the web/desktop clients, so automatically archiving
  would silently remove sessions from other clients. MOpenCode deliberately leaves archiving manual.
- **PR/branch/worktree/model badges, right panel, terminal splits, previews** — those are desktop
  surfaces outside the sidebar's own state; the TUI keeps its own workspace label and session
  footer instead.
- **Settled-history paging** — `session.list` returns at most 100 sessions and has no cursor for
  the TUI list; older archived sessions beyond that window are not shown until the limit changes.
- **Message-content search** — the server's session search matches titles only; content search
  would need a new server endpoint.

## Fork base and first upstream sync

This fork was created from OpenCode 1.18.11 and therefore predates the current upstream layout
(upstream `dev` is now 2.4.3, with the CLI under `packages/cli` and a client-backed TUI). The
upstream-sync workflow performs the merge correctly and, on its first run, found real conflicts in
the files this fork changes. It reports them in an `Upstream sync blocked` issue rather than
force-pushing or inventing resolutions.

That migration is the remaining upstream work: the sidebar model and tests port over unchanged, but
`dialog-session-list.tsx`, `context/local.tsx`, `ui/dialog-select.tsx`, keybinds and the
install/upgrade code have to be adapted to 2.4.3's `@opencode/client` data layer and
`packages/cli` command layout. Until then, releases are built from the 1.18.11 line and the daily
sync keeps a single, de-duplicated report instead of failing silently.

## Working on the fork

```bash
bun install
bun run --cwd packages/tui typecheck
bun run --cwd packages/opencode typecheck
(cd packages/tui && bun test)
(cd packages/opencode && bun test test/installation/installation.test.ts)
```

The sidebar model lives in `packages/tui/src/session-sidebar.ts` with tests in
`packages/tui/test/session-sidebar.test.ts`; the dialog is
`packages/tui/src/component/dialog-session-list.tsx`. The unarchive extension is in the session
HttpApi group/handler and the core session projector.

## License

MIT, same as OpenCode. Upstream copyright and history are preserved.
