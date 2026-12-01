import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, untrack } from "solid-js"
import { Portal } from "solid-js/web"
import { createStore } from "solid-js/store"
import { Key } from "@solid-primitives/keyed"
import { createEventListener } from "@solid-primitives/event-listener"
import { createResizeObserver } from "@solid-primitives/resize-observer"
import { ActivityRing } from "@opencode/ui/activity-ring"
import { Button } from "@opencode/ui/button"
import { useDialog } from "@opencode/ui/context/dialog"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitleGroup } from "@opencode/ui/dialog"
import { Icon } from "@opencode/ui/icon"
import { IconButton } from "@opencode/ui/icon-button"
import { Loader } from "@opencode/ui/loader"
import { Menu } from "@opencode/ui/menu"
import { displayName } from "@opencode/ui/project-avatar"
import { TextInput } from "@opencode/ui/text-input"
import { writeClipboard } from "@opencode/session-ui/copy"
import { usePlatform } from "@/runtime/platform/platform"
import { useLanguage } from "@/runtime/i18n/language"
import { ServerConnection, useServers } from "@/runtime/server/registry"
import { useGlobal } from "@/runtime/server/runtime"
import { createSessionRowNavigation } from "@/shell/titlebar/tab-strip"
import { sessionTabTitle } from "@/shell/titlebar/tab-title"
import { DeleteSessionDialog } from "@/shell/titlebar/recent-sessions"
import { RenameDialog } from "@/shell/titlebar/project-session-row"
import { createSessionPins } from "@/shell/titlebar/sidebar-pins"
import { notifySessionTabsRemoved } from "@/shell/titlebar/session-events"
import { recentSessionKey, splitRecentSessionKey } from "@/shell/titlebar/recent-sessions-model"
import { ProjectIcon } from "@/shell/layout/project-icon"
import { SessionCopyMenu } from "@/session/session-copy-menu"
import { SessionReadMenuItem } from "@/session/session-read-menu-item"
import { sessionTreeIDs } from "@/session/requests/session-request-tree"
import { findInThread } from "@/session/find-intent"
import { createDraftComposerState } from "@/composer/state"
import { createTabComposerState } from "@/composer/persistence"
import { isAttachment } from "@/composer/prompt-parts"
import { showToast } from "@/shell/notifications/toast"
import { setSidebarUnread } from "@/shell/sidebar-peek"
import { createProjectSessionActions } from "@/shell/tabs/project-sessions"
import { useLayout } from "@/shell/state/layout"
import { tabKey, useTabs, type DraftTab, type Tab } from "@/shell/tabs/tabs"
import { arrayMove } from "@/runtime/array-move"
import { base64Encode } from "@opencode/util/encode"
import { uuid } from "@opencode/util/uuid"
import { createApiForServer } from "@/runtime/server/api"
import {
  activeOrderKeyBetween,
  activeOrderKeyOf,
  canSnooze,
  customSnoozeUntil,
  localDate,
  localTime,
  moveActiveOrder,
  observeWorking,
  partitionRows,
  rangeT3Selection,
  relativeTime,
  snoozePresets,
  snoozeWakeLabel,
  t3ModelLabel,
  t3Row,
  t3SweepKeys,
  toggleT3Selection,
  visibleShelfRows,
  type T3Row,
  type T3RowStatus,
  type T3Shelf,
  type T3Status,
  type T3WorkingState,
} from "./model"
import { createT3SessionSource, type T3Entry } from "./source"
import { createT3State } from "./state"
import { useT3Status } from "./status"
import {
  archiveFailed,
  archiveObserved,
  archiveSucceeded,
  createArchiveState,
  requestArchive,
  type T3ArchiveState,
} from "./archive-state"
import type { T3Arrangement, T3PinArrangement } from "./arrangement"
import "./t3-sidebar.css"

const SETTLED_INITIAL = 10

const SETTLED_PAGE = 25

type T3SweepAction = "settle" | "unsettle" | "wake"

function sameList(left: readonly string[], right: readonly string[]) {
  return left === right || (left.length === right.length && left.every((value, index) => value === right[index]))
}

const STATUS_LABEL: Record<T3Status | "woke", string> = {
  approval: "sidebar.t3.status.approval",
  input: "sidebar.t3.status.input",
  working: "sidebar.t3.status.working",
  failed: "sidebar.t3.status.failed",
  done: "sidebar.t3.status.done",
  woke: "sidebar.t3.status.woke",
  ready: "sidebar.t3.status.ready",
}

const STATUS_DOT: Record<"approval" | "input" | "failed" | "done", string> = {
  approval: "bg-v2-state-fg-warning",
  input: "bg-v2-text-text-base",
  failed: "bg-v2-state-fg-danger",
  done: "bg-v2-state-fg-success",
}

function statusDot(status: T3RowStatus) {
  switch (status) {
    case "approval":
      return STATUS_DOT.approval
    case "input":
      return STATUS_DOT.input
    case "failed":
      return STATUS_DOT.failed
    case "done":
      return STATUS_DOT.done
  }
}

export function T3Sidebar(props: { currentTab: Tab | undefined; onNewSession: () => void }) {
  const language = useLanguage()
  const platform = usePlatform()
  const global = useGlobal()
  const servers = useServers()
  const tabs = useTabs()
  const layout = useLayout()
  const dialog = useDialog()
  const pins = createSessionPins()
  const state = createT3State()
  const source = createT3SessionSource(state.scope)
  const statusFor = useT3Status()
  const projectSessions = createProjectSessionActions()

  const [searchQuery, setSearchQuery] = createSignal("")
  const [searchIndex, setSearchIndex] = createSignal(-1)
  const [settledLimit, setSettledLimit] = createSignal(SETTLED_INITIAL)
  const [railHeight, setRailHeight] = createSignal(0)
  const [clock, setClock] = createSignal(Date.now())
  const [workingStates, setWorkingStates] = createSignal(new Map<string, T3WorkingState>())

  const clockTimer = setInterval(() => setClock(Date.now()), 1_000)

  onCleanup(() => clearInterval(clockTimer))

  // Snooze presets depend on the current minute, not the second. Keeping the same array while the menu is open
  // prevents a clock tick from replacing the menu items under the pointer.
  const snoozeOptions = createMemo(() => snoozePresets(Math.floor(clock() / 60_000) * 60_000), undefined, {
    equals: (left, right) =>
      left.length === right.length &&
      left.every((preset, index) => preset.id === right[index]?.id && preset.until === right[index]?.until),
  })

  createEffect(on(searchQuery, (query) => source.search(query), { defer: true }))
  createEffect(on(searchQuery, () => setSearchIndex(-1)))

  const pinnedLoads = new Map<string, unknown>()

  // Archive and un-archive from the same row queue in order, so a fast Undo cannot reach the server first.
  const archiveRequests = new Map<string, Promise<unknown>>()
  const archiveStates = new Map<string, T3ArchiveState>()

  // Pinned sessions outside the first page still need their info; load them once per server context.
  createEffect(() => {
    pins.keys().forEach((key) => {
      const pin = splitRecentSessionKey(key)

      if (!pin) return

      const ctx = global.serverCtx(ServerConnection.Key.make(pin.server))

      if (!ctx || ctx.sdk.connection.status() !== "connected") return

      if (ctx.data.session.get(pin.sessionID) || pinnedLoads.get(key) === ctx) return

      pinnedLoads.set(key, ctx)
      void ctx.data.session.sync(pin.sessionID).catch(() => undefined)
    })
  })

  const pinnedEntries = createMemo<T3Entry[]>(() => {
    const resolved = new Map(source.entries().map((entry) => [entry.key, entry]))

    return pins.keys().flatMap((key): T3Entry[] => {
      const pin = splitRecentSessionKey(key)

      if (!pin) return []

      const server = ServerConnection.Key.make(pin.server)
      const ctx = global.serverCtx(server)
      const conn = global.servers.list().find((item) => ServerConnection.key(item) === server)
      const session = ctx?.data.session.get(pin.sessionID)

      if (!ctx || !conn || !session) return []

      return [
        resolved.get(`${server}\u0000${session.id}`) ?? {
          key: `${server}\u0000${session.id}`,
          server,
          conn,
          ctx,
          session,
        },
      ]
    })
  })

  const searching = () => searchQuery().trim().length > 0

  const searchEntries = createMemo(() => {
    const byKey = new Map(source.searchEntries().map((entry) => [entry.key, entry]))

    return source.searchState.results
      .flatMap((result) => {
        const entry = byKey.get(`${result.server}\u0000${result.session.id}`)

        return entry ? [entry] : []
      })
      .toSorted((left, right) => searchScore(right, searchQuery()) - searchScore(left, searchQuery()))
  })

  const allEntries = createMemo(() => {
    const seen = new Set<string>()

    return [...source.entries(), ...pinnedEntries()].filter((entry) => {
      if (seen.has(entry.key)) return false
      seen.add(entry.key)

      return true
    })
  })

  const projectOptions = createMemo(() => {
    const projects = new Map<string, { id: string; label: string }>()

    source.connections().forEach((item) => {
      item.ctx.projects.list().forEach((project) => {
        if (!projects.has(project.id)) projects.set(project.id, { id: project.id, label: displayName(project) })
      })
    })

    return [...projects.values()].toSorted((left, right) => left.label.localeCompare(right.label))
  })

  const inScope = (entry: T3Entry) => {
    const scope = state.scope()

    return scope.length === 0 || scope.includes(entry.session.projectID)
  }

  const scopeLabel = () => {
    const scope = state.scope()

    if (scope.length === 0) return language.t("sidebar.t3.scope.all")

    if (scope.length === 1)
      return projectOptions().find((project) => project.id === scope[0])?.label ?? language.t("sidebar.t3.scope.one")

    return language.plural("sidebar.t3.scope.count", scope.length)
  }

  // A plain function, not a memo: it is read by other memos and the search list, so a memo here only added a layer
  // that could hold a stale or empty value while the search results changed.
  const visibleEntries = () => {
    const scoped = allEntries().filter(inScope)

    if (!searching()) return scoped

    const seen = new Set<string>()

    return [...scoped, ...searchEntries().filter(inScope)].filter((entry) => {
      if (seen.has(entry.key)) return false
      seen.add(entry.key)

      return true
    })
  }

  const pinned = (entry: T3Entry) => pins.pinned(entry.server, entry.session.id)

  const pinOrder = createMemo(() => {
    const indexes = new Map<string, number>()

    pins.keys().forEach((key, index) => {
      const pin = splitRecentSessionKey(key)

      if (pin) indexes.set(pins.identity(pin.server, pin.sessionID), index)
    })

    return indexes
  })

  const pinIndex = (entry: T3Entry) => pinOrder().get(pins.identity(entry.server, entry.session.id))

  const statusById = createMemo(() => new Map(visibleEntries().map((entry) => [entry.key, statusFor(entry)])))

  const entryByKey = createMemo(() => new Map(visibleEntries().map((entry) => [entry.key, entry])))

  const rows = createMemo(() =>
    visibleEntries().map((entry) => {
      const status = statusById().get(entry.key)

      return t3Row({
        row: {
          key: entry.key,
          id: entry.session.id,
          created: entry.session.time.created,
          updated: entry.session.time.updated,
          idle: entry.session.time.idle,
          archived: entry.session.time.archived,
          status: status?.status ?? "ready",
        },
        meta: state.meta(entry.key),
        questions: status?.requests.form ? [status.requests.form.id] : [],
        now: clock(),
      })
    }),
  )

  const rowByKey = createMemo(() => new Map(rows().map((row) => [row.input.key, row])))

  // A new question, approval or failure ends a snooze at once; the persisted row then shows Woke until visited.
  createEffect(() => {
    rows().forEach((row) => {
      const snooze = state.snoozeOf(row.input.key)

      if (!snooze || row.state.snoozed || row.state.woke || state.state.woke[row.input.key] !== undefined) return

      const status = statusById().get(row.input.key)?.status ?? "ready"

      if (status === "approval" || status === "failed") untrack(() => state.raise(row.input.key))
      else if (status === "input") {
        const known = new Set(snooze.questions)
        const questions = statusById().get(row.input.key)?.requests.form

        if (questions && !known.has(questions.id)) untrack(() => state.raise(row.input.key))
      }
    })
  })

  // Working keeps a stopped row for T3's two-second exit grace, then returns it to the top of Active.
  const previousWorking = new Map<string, T3WorkingState>()

  createEffect(() => {
    const now = clock()
    const current = rows()

    const observations = current.map((row) => {
      const entry = entryByKey().get(row.input.key)

      return {
        key: row.input.key,
        working: row.input.status === "working",
        actionable: row.input.status === "approval" || row.input.status === "input" || row.input.status === "failed",
        excluded: row.state.archived || row.state.snoozed || (!!entry && pinned(entry)),
      }
    })

    const observed = observeWorking({ previous: previousWorking, observations, now })

    previousWorking.clear()
    observed.states.forEach((value, key) => previousWorking.set(key, value))
    setWorkingStates(new Map(observed.states))
  })

  const working = (row: T3Row) => workingStates().get(row.input.key)?.working ?? row.input.status === "working"

  const sections = createMemo(() =>
    partitionRows({
      rows: rows(),
      pinned: (key) => {
        const entry = entryByKey().get(key)

        return !!entry && pinned(entry)
      },
      pinnedIndex: (key) => {
        const entry = entryByKey().get(key)

        return entry ? pinIndex(entry) : undefined
      },
      workingShelf: state.workingShelf(),
      working,
    }),
  )

  const pinnedKeys = createMemo(() => sections().pinned.map((row) => row.input.key), [], { equals: sameList })

  const activeKeys = createMemo(() => sections().active.map((row) => row.input.key), [], { equals: sameList })

  const anyUnread = createMemo(() =>
    [sections().working, sections().snoozed, sections().settled, sections().pinned, sections().active].some((rows) =>
      rows.some((row) => row.input.status === "done" || row.input.status === "failed"),
    ),
  )

  createEffect(() => setSidebarUnread(anyUnread()))
  onCleanup(() => setSidebarUnread(false))

  const routeKey = createMemo(() => {
    const route = layout.route()

    if (route.type !== "session") return

    const ctx = global.serverCtx(route.server)

    return `${route.server}\u0000${ctx?.data.session.root(route.sessionId) ?? route.sessionId}`
  })

  const shelfExpanded = (shelf: T3Shelf) => state.state.shelves[shelf]

  // The bottom dock shares at most half the rail, so an expanded accordion always leaves Recents usable.
  const shelfDockCap = () => (railHeight() > 0 ? Math.floor(railHeight() / 2) : 0)

  // Open shelves split the dock's body budget evenly; each list then scrolls inside its share.
  const shelfBodyCap = () => {
    const cap = shelfDockCap()

    if (cap === 0) return

    const sectionCount =
      1 + ((sections().working?.length ?? 0) > 0 ? 1 : 0) + ((sections().snoozed?.length ?? 0) > 0 ? 1 : 0)

    const expandedCount =
      ((sections().working?.length ?? 0) > 0 && shelfExpanded("working") ? 1 : 0) +
      ((sections().snoozed?.length ?? 0) > 0 && shelfExpanded("snoozed") ? 1 : 0) +
      ((sections().settled?.length ?? 0) > 0 && shelfExpanded("settled") ? 1 : 0)

    // Dock 4px top padding, 28px headers, and 2px gaps (Tailwind's 0.25rem spacing).
    const chrome = 4 + sectionCount * 28 + (sectionCount - 1) * 2

    return `${Math.max(0, Math.floor((cap - chrome) / Math.max(1, expandedCount)))}px`
  }

  const workingRows = createMemo(() =>
    visibleShelfRows({ rows: sections().working ?? [], expanded: shelfExpanded("working"), routeKey: routeKey() }),
  )

  const snoozedRows = createMemo(() =>
    visibleShelfRows({ rows: sections().snoozed ?? [], expanded: shelfExpanded("snoozed"), routeKey: routeKey() }),
  )

  const settledRows = createMemo(() => {
    const list = sections().settled ?? []

    if (!shelfExpanded("settled")) return visibleShelfRows({ rows: list, expanded: false, routeKey: routeKey() })

    const visible = list.slice(0, settledLimit())
    const current = routeKey()

    if (current && !visible.some((row) => row.input.key === current)) {
      const route = list.find((row) => row.input.key === current)

      if (route) visible.push(route)
    }

    return visible
  })

  const workingVisibleKeys = createMemo(() => workingRows().map((row) => row.input.key), [], { equals: sameList })

  const snoozedVisibleKeys = createMemo(() => snoozedRows().map((row) => row.input.key), [], { equals: sameList })

  const settledVisibleKeys = createMemo(() => settledRows().map((row) => row.input.key), [], { equals: sameList })

  const hiddenSettled = () => Math.max(0, (sections().settled?.length ?? 0) - settledRows().length)

  const searchRowKeys = createMemo(
    () => {
      const byKey = new Map(rows().map((row) => [row.input.key, row]))

      return searchEntries().flatMap((entry) => {
        const row = byKey.get(entry.key)

        return row ? [row.input.key] : []
      })
    },
    [],
    { equals: sameList },
  )

  // Opening a row records the visit before navigating, so a just-finished run never leaves a Done marker.
  const visit = (key: string) => state.visit(key, Date.now())

  createEffect(() => {
    const key = routeKey()

    if (!key) return

    const entry = entryByKey().get(key)
    const updated = entry?.session.time.updated ?? 0

    untrack(() => state.visit(key, Math.max(Date.now(), updated)))
  })

  // Requests, failures and messages from another client end a snooze early, matching T3's hand-raise wake.
  createEffect(() => {
    source.connections().forEach((item) => {
      const raise = (sessionID: string) => {
        const key = `${item.server}\u0000${item.ctx.data.session.root(sessionID)}`

        if (state.snoozeOf(key)) state.raise(key)
      }

      onCleanup(
        item.ctx.data.on("session.archived", (event) => {
          const key = `${item.server}\u0000${event.data.sessionID}`
          archiveStates.set(key, archiveObserved(archiveStates.get(key) ?? createArchiveState(true), true))
        }),
      )
      onCleanup(
        item.ctx.data.on("session.unarchived", (event) => {
          const key = `${item.server}\u0000${event.data.sessionID}`
          archiveStates.set(key, archiveObserved(archiveStates.get(key) ?? createArchiveState(false), false))
        }),
      )
      onCleanup(item.ctx.data.on("session.execution.failed", (event) => raise(event.data.sessionID)))
      onCleanup(
        item.ctx.data.on("session.inbox.enqueued", (event) => {
          if (event.data.item.type === "user") raise(event.data.sessionID)
        }),
      )
      onCleanup(item.ctx.data.on("permission.asked", (event) => raise(event.data.sessionID)))
      onCleanup(item.ctx.data.on("form.created", (event) => raise(event.data.form.sessionID)))
      onCleanup(
        item.ctx.data.on("session.deleted", (event) => state.prune(`${item.server}\u0000${event.data.sessionID}`)),
      )
    })
  })

  const openEntry = (entry: T3Entry) => {
    const project = entry.ctx.projects.forSession(entry.session)
    const directory = project?.worktree ?? entry.session.location.directory

    visit(entry.key)
    projectSessions.openProjectSession(entry.conn, directory, entry.session, { preview: true })
  }

  const openTab = (entry: T3Entry) =>
    tabs.store.find(
      (tab) => tab.type === "session" && tab.server === entry.server && tab.sessionId === entry.session.id,
    )

  const closeTab = (entry: T3Entry) => {
    const tab = openTab(entry)

    if (!tab) return

    const index = tabs.store.findIndex((item) => tabKey(item) === tabKey(tab))

    if (index !== -1) tabs.closeTab(index)
  }

  const showUndo = (title: string, undo: () => void) =>
    showToast({ title, actions: [{ label: language.t("sidebar.t3.undo"), onClick: undo }] })

  const snooze = (entry: T3Entry, until: number) => {
    const status = statusById().get(entry.key)
    const previous = state.snoozeOf(entry.key)

    state.snooze(entry.key, until, status?.requests.form ? [status.requests.form.id] : [], status?.status === "failed")
    showUndo(language.t("sidebar.t3.toast.snoozed"), () =>
      previous ? state.setSnooze(entry.key, previous) : state.wake(entry.key),
    )
  }

  const wake = (entry: T3Entry) => {
    const previous = state.snoozeOf(entry.key)

    state.wake(entry.key)
    showUndo(language.t("sidebar.t3.toast.woke"), () => (previous ? state.setSnooze(entry.key, previous) : undefined))
  }

  const pin = (entry: T3Entry) => {
    const snapshot = [...pins.keys()]

    pins.pinTop(entry.server, entry.session.id)
    showUndo(language.t("sidebar.t3.toast.pinned"), () => pins.restore(snapshot))
  }

  const unpin = (entry: T3Entry) => {
    const snapshot = [...pins.keys()]

    pins.unpin(entry.server, entry.session.id)
    showUndo(language.t("sidebar.t3.toast.unpinned"), () => pins.restore(snapshot))
  }

  const archiveStateOf = (entry: T3Entry) =>
    archiveStates.get(entry.key) ?? createArchiveState(entry.session.time.archived !== undefined)

  const applyPinArrangement = (entry: T3Entry, arrangement: T3PinArrangement) => {
    const identity = pins.identity(entry.server, entry.session.id)

    const keys = [...pins.keys()].filter((key) => {
      const pin = splitRecentSessionKey(key)

      return !pin || pins.identity(pin.server, pin.sessionID) !== identity
    })

    if (!arrangement.pinned) return pins.unpin(entry.server, entry.session.id)

    keys.splice(
      Math.min(Math.max(arrangement.pinIndex, 0), keys.length),
      0,
      recentSessionKey(entry.server, entry.session.id),
    )
    pins.restore(keys)
  }

  const arrangementOf = (entry: T3Entry): T3Arrangement => {
    const index = pinIndex(entry)

    return {
      pin: { pinned: index !== undefined, pinIndex: index ?? -1 },
      local: {
        activeOrderKey: state.state.activeOrder[entry.key],
        unsettledAt: state.state.unsettled[entry.key],
        snooze: state.snoozeOf(entry.key),
        wokeAt: state.state.woke[entry.key],
      },
    }
  }

  const applyArrangement = (entry: T3Entry, arrangement: T3Arrangement) => {
    applyPinArrangement(entry, arrangement.pin)
    state.restoreArrangement(entry.key, arrangement.local)
  }

  const rememberArchived = (entry: T3Entry, at: number | undefined) =>
    entry.ctx.data.session.remember({
      ...entry.session,
      time: { ...entry.session.time, archived: at },
    })

  const archive = (
    entry: T3Entry,
    archived: boolean,
    options: { after?: (arrangement: T3Arrangement) => T3Arrangement; silent?: boolean } = {},
  ) => {
    const before = arrangementOf(entry)

    // T3 moves the row at once; the server call follows. The coordinator decides what a late result may still apply.
    rememberArchived(entry, archived ? Date.now() : undefined)
    source.setArchived(entry, archived)

    if (archived) {
      state.settle(entry.key)
      pins.unpin(entry.server, entry.session.id)
      notifySessionTabsRemoved({
        server: entry.server,
        directory: entry.session.location.directory,
        sessionIDs: [entry.session.id],
      })
    } else {
      state.unsettle(entry.key)
    }

    // A cross-section gesture adds its own placement to the arrangement the archive produced. Compose it here so a
    // late confirmation keeps the drop instead of restoring the pre-gesture section.
    const current = arrangementOf(entry)
    const after = options.after ? options.after(current) : current
    const requested = requestArchive(archiveStateOf(entry), archived, before, after)
    archiveStates.set(entry.key, requested.state)
    const id = requested.operation.id

    const undo = () => archive(entry, !archived, { after: () => before, silent: true })

    if (!options.silent)
      showUndo(language.t(archived ? "sidebar.t3.toast.settled" : "sidebar.t3.toast.unsettled"), undo)

    const previousRequest = archiveRequests.get(entry.key) ?? Promise.resolve()

    const request = previousRequest.then(
      () => entry.ctx.sdk.api.session.update({ sessionID: entry.session.id, archived }),
      () => entry.ctx.sdk.api.session.update({ sessionID: entry.session.id, archived }),
    )

    archiveRequests.set(entry.key, request)

    const cleanup = () => {
      if (archiveRequests.get(entry.key) === request) archiveRequests.delete(entry.key)
    }

    request.then(cleanup, cleanup)

    void request.then(
      () => {
        const result = archiveSucceeded(archiveStates.get(entry.key) ?? requested.state, id)
        archiveStates.set(entry.key, result.state)
        result.effects.forEach((effect) => applyArrangement(entry, effect.arrangement))
      },
      () => {
        void entry.ctx.sdk.api.session.get({ sessionID: entry.session.id }).then(
          (response) => reconcileFailedArchive(entry, id, response.time.archived !== undefined, requested.state),
          () =>
            reconcileFailedArchive(
              entry,
              id,
              (archiveStates.get(entry.key) ?? requested.state).confirmed,
              requested.state,
            ),
        )
      },
    )

    return undo
  }

  function reconcileFailedArchive(entry: T3Entry, id: number, serverArchived: boolean, fallback: T3ArchiveState) {
    const result = archiveFailed(archiveStates.get(entry.key) ?? fallback, id, serverArchived)
    archiveStates.set(entry.key, result.state)

    result.effects.forEach((effect) => {
      rememberArchived(entry, effect.archived ? Date.now() : undefined)
      source.setArchived(entry, effect.archived)
      applyArrangement(entry, effect.arrangement)
    })

    showToast({
      title: language.t("common.requestFailed"),
      description: language.t(serverArchived ? "sidebar.t3.toast.settleFailed" : "sidebar.t3.toast.unsettleFailed"),
    })
  }

  const dismissWoke = (entry: T3Entry) => state.dismissWoke(entry.key)

  const movePin = (entry: T3Entry, direction: -1 | 1) => {
    const keys = [...pins.keys()]
    const identity = pins.identity(entry.server, entry.session.id)

    const index = keys.findIndex((key) => {
      const pin = splitRecentSessionKey(key)

      return !!pin && pins.identity(pin.server, pin.sessionID) === identity
    })

    const target = index + direction

    if (index === -1 || target < 0 || target >= keys.length) return

    const [moved] = keys.splice(index, 1)
    keys.splice(target, 0, moved!)
    pins.restore(keys)
  }

  const moveActive = (entry: T3Entry, direction: -1 | 1) => {
    const move = moveActiveOrder(sections().active, entry.key, direction)

    if (move) state.setActiveOrder(move.key, move.orderKey)
  }

  const pinKeyOf = (entry: T3Entry) => {
    const identity = pins.identity(entry.server, entry.session.id)

    return pins.keys().find((key) => {
      const pin = splitRecentSessionKey(key)

      return !!pin && pins.identity(pin.server, pin.sessionID) === identity
    })
  }

  const movePinnedTo = (current: readonly string[], next: readonly string[]) => {
    const raw = (key: string) => {
      const entry = entryByKey().get(key)

      return entry ? pinKeyOf(entry) : undefined
    }

    const visible = current.flatMap((key) => raw(key) ?? [])
    const ordered = next.flatMap((key) => raw(key) ?? [])
    pins.reorder(visible, ordered)
  }

  const activeOrderKeyFor = (moved: string, next: readonly string[]) => {
    const ordered = next.flatMap((key) => {
      const row = rowByKey().get(key)

      return row ? [row] : []
    })

    const index = ordered.findIndex((row) => row.input.key === moved)

    if (index === -1) return

    const before = ordered[index - 1]
    const after = ordered[index + 1]

    return activeOrderKeyBetween(before ? activeOrderKeyOf(before) : null, after ? activeOrderKeyOf(after) : null)
  }

  const moveActiveTo = (moved: string, next: readonly string[]) => {
    const orderKey = activeOrderKeyFor(moved, next)

    if (orderKey) state.setActiveOrder(moved, orderKey)
  }

  const canMovePin = (entry: T3Entry, direction: -1 | 1) => {
    const keys = pins.keys()
    const identity = pins.identity(entry.server, entry.session.id)

    const index = keys.findIndex((key) => {
      const pin = splitRecentSessionKey(key)

      return !!pin && pins.identity(pin.server, pin.sessionID) === identity
    })

    return index !== -1 && index + direction >= 0 && index + direction < keys.length
  }

  const canMoveActive = (entry: T3Entry, direction: -1 | 1) => {
    const list = sections().active
    const index = list.findIndex((row) => row.input.key === entry.key)

    return index !== -1 && index + direction >= 0 && index + direction < list.length
  }

  const rename = (entry: T3Entry) =>
    void dialog.show(() => (
      <RenameDialog
        title={sessionTabTitle(entry.session.title, language.t("session.tab.session"))}
        onRename={(title) =>
          entry.ctx.sdk.api.session.update({ sessionID: entry.session.id, title }).then(() => undefined)
        }
      />
    ))

  const remove = (entry: T3Entry) =>
    void dialog.show(() => (
      <DeleteSessionDialog
        title={sessionTabTitle(entry.session.title, language.t("session.tab.session"))}
        onConfirm={() => {
          const ids = sessionTreeIDs(entry.ctx.data.session.list(), entry.session.id)

          void entry.ctx.data.session.remove(entry.session.id).then(
            () => {
              state.prune(entry.key)
              pins.unpin(entry.server, entry.session.id)
              notifySessionTabsRemoved({
                server: entry.server,
                directory: entry.session.location.directory,
                sessionIDs: ids,
              })
            },
            () =>
              showToast({
                title: language.t("session.delete.failed.title"),
                description: language.t("session.delete.failed.title"),
              }),
          )
        }}
      />
    ))

  const copyPath = async (entry: T3Entry) => {
    const project = entry.ctx.projects.forSession(entry.session)
    const path = project?.worktree ?? entry.session.location.directory

    const written = platform.writeClipboardText
      ? await platform.writeClipboardText(path).then(
          () => true,
          () => false,
        )
      : await writeClipboard(path)

    if (!written)
      showToast({
        variant: "error",
        title: language.t("common.requestFailed"),
        description: language.t("sidebar.t3.copyPathFailed"),
      })
  }

  const markRead = (entry: T3Entry) => entry.ctx.notification.session.markRead(entry.session.id)

  const settle = (entry: T3Entry) => archive(entry, true)

  const unsettle = (entry: T3Entry, after?: (arrangement: T3Arrangement) => T3Arrangement) =>
    archive(entry, false, { after })

  const customSnooze = (entry: T3Entry) =>
    void dialog.show(() => (
      <CustomSnoozeDialog
        onPick={(until) => {
          dialog.close()
          snooze(entry, until)
        }}
      />
    ))

  const draftComposer = (tab: DraftTab) => tabs.state(tab, "prompt", () => createDraftComposerState(tab.draftID))

  const draftText = (tab: DraftTab) =>
    draftComposer(tab)
      .current()
      .flatMap((part) => (part.type === "text" ? [part.content] : []))
      .join("")
      .trim()

  const draftSelected = (tab: DraftTab) => {
    const route = layout.route()

    return route.type === "draft" && route.draftID === tab.draftID
  }

  const drafts = createMemo(() =>
    tabs.store.filter((tab): tab is DraftTab => {
      if (tab.type !== "draft") return false

      if (draftSelected(tab)) return true

      const composer = draftComposer(tab)

      return !!draftText(tab) || composer.current().some(isAttachment) || composer.context.items().length > 0
    }),
  )

  const discardDraft = (tab: DraftTab) => {
    const index = tabs.store.findIndex((item) => tabKey(item) === tabKey(tab))

    if (index !== -1) tabs.closeTab(index)
  }

  const navKeys = createMemo(() => {
    if (searching()) return searchRowKeys()

    return [
      ...(sections().pinned ?? []).map((row) => row.input.key),
      ...(sections().active ?? []).map((row) => row.input.key),
      ...(snoozedRows() ?? []).map((row) => row.input.key),
      ...(workingRows() ?? []).map((row) => row.input.key),
      ...(settledRows() ?? []).map((row) => row.input.key),
    ]
  })

  const [selection, setSelection] = createStore<{ keys: string[]; anchor?: string; sweeping: boolean }>({
    keys: [],
    anchor: undefined,
    sweeping: false,
  })

  const selected = (key: string) => selection.keys.includes(key)

  const selectedEntries = createMemo(() =>
    selection.keys.flatMap((key) => {
      const entry = entryByKey().get(key)

      return entry ? [entry] : []
    }),
  )

  const selectRange = (key: string) => {
    const next = rangeT3Selection({
      keys: selection.keys,
      anchor: selection.anchor,
      key,
      open: routeKey(),
      ordered: navKeys(),
    })

    setSelection({ keys: next.keys, anchor: next.anchor, sweeping: selection.sweeping })
  }

  const toggleSelected = (key: string) => {
    const next = toggleT3Selection({
      keys: selection.keys,
      anchor: selection.anchor,
      key,
      open: routeKey(),
      ordered: navKeys(),
    })

    setSelection({ keys: next.keys, anchor: next.anchor, sweeping: false })
  }

  const clearSelection = () => setSelection({ keys: [], anchor: undefined, sweeping: false })

  // A scope change hides selected rows and resets paging, as T3 does when its project filter changes.
  const setProjectScope = (projectIDs: readonly string[]) => {
    clearSelection()
    setSettledLimit(SETTLED_INITIAL)
    state.setScope(projectIDs)
  }

  createEventListener(window, "pointerup", () => setSelection("sweeping", false))

  const rowRefs = new Map<string, HTMLElement>()

  const hints = createSessionRowNavigation({
    keys: navKeys,
    current: routeKey,
    unread: (key) => {
      const row = rowByKey().get(key)

      return !!row && (row.input.status === "done" || row.input.status === "failed")
    },
    navigate: (key, reveal) => {
      const entry = entryByKey().get(key)

      if (!entry) return

      openEntry(entry)

      if (reveal) rowRefs.get(key)?.scrollIntoView({ behavior: "instant", block: "nearest" })
    },
  })

  const navIndex = createMemo(() => new Map(navKeys().map((key, index) => [key, index] as const)))

  const shortcutOf = (key: string) => {
    const index = navIndex().get(key)

    return hints() && index !== undefined && index < 9 ? index + 1 : undefined
  }

  const pinEntries = (entries: readonly T3Entry[]) => {
    const targets = entries.filter((entry) => entry.session.time.archived === undefined)
    const snapshot = [...pins.keys()]

    targets.forEach((entry) => pins.pinTop(entry.server, entry.session.id))

    if (targets.length > 0) showUndo(language.t("sidebar.t3.toast.pinned"), () => pins.restore(snapshot))

    return targets.length
  }

  const unpinEntries = (entries: readonly T3Entry[]) => {
    const targets = entries.filter((entry) => pinned(entry))
    const snapshot = [...pins.keys()]

    targets.forEach((entry) => pins.unpin(entry.server, entry.session.id))

    if (targets.length > 0) showUndo(language.t("sidebar.t3.toast.unpinned"), () => pins.restore(snapshot))

    return targets.length
  }

  const settleEntries = (entries: readonly T3Entry[], archived: boolean) => {
    const targets = entries.filter((entry) =>
      archived ? entry.session.time.archived === undefined : entry.session.time.archived !== undefined,
    )

    if (targets.length === 0) return 0

    const undos = targets.map((entry) => archive(entry, archived, { silent: true }))

    showUndo(
      language.plural(archived ? "sidebar.t3.selection.settled" : "sidebar.t3.selection.unsettled", undos.length),
      () => {
        ;[...undos].reverse().forEach((undo) => undo())
      },
    )

    return undos.length
  }

  const wakeEntries = (entries: readonly T3Entry[]) => {
    const targets = entries.filter((entry) => state.snoozeOf(entry.key) !== undefined)
    const previous = targets.map((entry) => [entry.key, state.snoozeOf(entry.key)] as const)

    targets.forEach((entry) => state.wake(entry.key))

    if (targets.length > 0)
      showUndo(language.plural("sidebar.t3.selection.woke", targets.length), () =>
        previous.forEach(([key, snooze]) => snooze && state.setSnooze(key, snooze)),
      )

    return targets.length
  }

  const bulkPin = () => {
    pinEntries(selectedEntries())
    clearSelection()
  }

  const bulkUnpin = () => {
    unpinEntries(selectedEntries())
    clearSelection()
  }

  const bulkSettle = () => {
    settleEntries(selectedEntries(), true)
    clearSelection()
  }

  const bulkUnsettle = () => {
    settleEntries(selectedEntries(), false)
    clearSelection()
  }

  const snoozeableSelectedEntries = () =>
    selectedEntries().filter((entry) => {
      if (entry.session.time.archived !== undefined) return false

      const status = statusById().get(entry.key)?.status ?? "ready"

      return canSnooze(status)
    })

  const bulkSnooze = (until: number) => {
    const entries = snoozeableSelectedEntries()
    const previous = entries.map((entry) => [entry.key, state.snoozeOf(entry.key)] as const)

    entries.forEach((entry) => {
      const status = statusById().get(entry.key)

      state.snooze(
        entry.key,
        until,
        status?.requests.form ? [status.requests.form.id] : [],
        status?.status === "failed",
      )
    })

    if (entries.length > 0)
      showUndo(language.plural("sidebar.t3.selection.snoozed", entries.length), () =>
        previous.forEach(([key, snooze]) => (snooze ? state.setSnooze(key, snooze) : state.wake(key))),
      )
    clearSelection()
  }

  const bulkCustomSnooze = () => {
    if (snoozeableSelectedEntries().length === 0) return

    void dialog.show(() => (
      <CustomSnoozeDialog
        onPick={(until) => {
          dialog.close()
          bulkSnooze(until)
        }}
      />
    ))
  }

  const bulkWake = () => {
    wakeEntries(selectedEntries())
    clearSelection()
  }

  const bulkRead = () => {
    selectedEntries().forEach(markRead)
    clearSelection()
  }

  const [regenerating, setRegenerating] = createStore<Record<string, boolean>>({})

  const [dragSource, setDragSource] = createSignal<string>()
  const [dragTarget, setDragTarget] = createSignal<string>()
  const [fileTarget, setFileTarget] = createSignal<string>()
  const dragging = () => dragSource() !== undefined
  let pendingDrag: { key: string; x: number; y: number } | undefined
  let suppressClick = false
  // macOS turns a Ctrl-click into a context menu. The context handler toggles Settle where no click follows, and the
  // click handler consumes the flag so a browser that emits both still toggles once, even when the row moved.
  let ctrlContextToggled = false
  let sweepStart: { action: T3SweepAction; key: string; x: number; y: number } | undefined
  let sweepClickSuppressed = false
  const [sweep, setSweep] = createStore<{ action?: T3SweepAction; keys: string[] }>({ keys: [] })

  createEventListener(window, "pointermove", (event) => {
    if (sweepStart) {
      const source = sweepStart
      const target = rowKeyAt({ x: event.clientX, y: event.clientY }) ?? source.key

      if (!sweep.action) {
        if (Math.hypot(event.clientX - source.x, event.clientY - source.y) < 4) return
        setSweep({ action: source.action, keys: [source.key] })
      }

      setSweep("keys", sweepKeys(source.key, target, source.action))

      return
    }

    if (!pendingDrag) return
    const source = dragSource()

    if (!source) {
      if (Math.hypot(event.clientX - pendingDrag.x, event.clientY - pendingDrag.y) < 4) return
      setDragSource(pendingDrag.key)
      document.documentElement.dataset.t3Dragging = ""
    }

    setDragTarget(dropTargetAt({ x: event.clientX, y: event.clientY }, dragSource() ?? pendingDrag.key))
  })

  createEventListener(window, "pointerup", (event) => {
    if (sweepStart) {
      const action = sweep.action
      const keys = [...sweep.keys]

      sweepStart = undefined
      setSweep({ action: undefined, keys: [] })

      if (action && keys.length > 0) {
        sweepClickSuppressed = true
        setTimeout(() => (sweepClickSuppressed = false), 0)
        applySweep(action, keys)
      }

      return
    }

    const source = dragSource()
    const target = source ? dropTargetAt({ x: event.clientX, y: event.clientY }, source) : undefined

    pendingDrag = undefined
    setDragSource(undefined)
    setDragTarget(undefined)
    delete document.documentElement.dataset.t3Dragging

    if (!source || !target) return
    suppressClick = true
    queueMicrotask(() => (suppressClick = false))
    finishDrag(source, target)
  })

  const startActionSweep = (
    entry: T3Entry,
    action: T3SweepAction,
    event: PointerEvent & { currentTarget: Element },
  ) => {
    if (!event.isPrimary || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return

    sweepStart = { action, key: entry.key, x: event.clientX, y: event.clientY }
  }

  const actionClick = (event: MouseEvent, run: () => void) => {
    event.stopPropagation()

    // The sweep already applied this action to the range. Its trailing click must not apply it again.
    if (sweepClickSuppressed) {
      sweepClickSuppressed = false
      event.preventDefault()

      return
    }

    run()
  }

  const sectionByKey = createMemo(
    () =>
      new Map([
        ...pinnedKeys().map((key) => [key, "pinned"] as const),
        ...activeKeys().map((key) => [key, "active"] as const),
        ...workingVisibleKeys().map((key) => [key, "working"] as const),
        ...snoozedVisibleKeys().map((key) => [key, "snoozed"] as const),
        ...settledVisibleKeys().map((key) => [key, "settled"] as const),
      ]),
  )

  const sectionKeys = (section: "pinned" | "active" | "working" | "snoozed" | "settled") => {
    if (section === "pinned") return pinnedKeys()

    if (section === "active") return activeKeys()

    if (section === "working") return workingVisibleKeys()

    if (section === "snoozed") return snoozedVisibleKeys()

    return settledVisibleKeys()
  }

  const rowKeyAt = (point: { x: number; y: number }) => {
    for (const element of document.elementsFromPoint(point.x, point.y)) {
      const row = element.closest<HTMLElement>("[data-t3-row]")

      if (row?.dataset.t3Row) return row.dataset.t3Row
    }
  }

  const sweepKeys = (origin: string, target: string, action: T3SweepAction) => {
    const section = sectionByKey().get(origin)

    if (!section) return []

    const allowed = (key: string) => {
      const entry = entryByKey().get(key)

      if (!entry) return false

      if (action === "settle") return entry.session.time.archived === undefined

      if (action === "unsettle") return entry.session.time.archived !== undefined

      return state.snoozeOf(key) !== undefined
    }

    const keys = t3SweepKeys({ ordered: sectionKeys(section), origin, target, allowed })

    return keys.length > 0 ? keys : [origin]
  }

  const applySweep = (action: T3SweepAction, keys: readonly string[]) => {
    const entries = keys.flatMap((key) => {
      const entry = entryByKey().get(key)

      return entry ? [entry] : []
    })

    if (action === "settle") settleEntries(entries, true)
    else if (action === "unsettle") settleEntries(entries, false)
    else wakeEntries(entries)
  }

  const activeDropIndex = (keys: readonly string[], zone: string | undefined, target: string) => {
    if (zone === "active") return 0

    if (zone === "active-end") return keys.length

    return keys.indexOf(target)
  }

  // dnd-kit reports the source as the target when the dragged row stays under the pointer, so the drop uses the pointer
  // stack and skips the source. This also makes the zero-height boundaries usable while a drag is active.
  const dropTargetAt = (point: { x: number; y: number }, source: string) => {
    const elements = document.elementsFromPoint(point.x, point.y)

    for (const element of elements) {
      const row = element.closest<HTMLElement>("[data-t3-row]")
      const id = row?.dataset.t3Row

      if (id && id !== source) return id

      const zone = element.closest<HTMLElement>("[data-t3-dropzone]")?.dataset.t3Dropzone

      if (zone) return zone

      if (element.closest('[data-shelf-section="settled"]')) return "zone:settled"
    }
  }

  const pinAt = (entry: T3Entry, index: number) => {
    const snapshot = [...pins.keys()]
    const identity = pins.identity(entry.server, entry.session.id)

    const keys = snapshot.filter((key) => {
      const pin = splitRecentSessionKey(key)

      return !pin || pins.identity(pin.server, pin.sessionID) !== identity
    })

    keys.splice(Math.min(Math.max(index, 0), keys.length), 0, recentSessionKey(entry.server, entry.session.id))
    pins.restore(keys)
    showUndo(language.t("sidebar.t3.toast.pinned"), () => pins.restore(snapshot))
  }

  const moveToActive = (entry: T3Entry, index: number) => {
    const source = sectionByKey().get(entry.key)
    const keys = activeKeys().filter((key) => key !== entry.key)
    const ordered = [...keys]
    ordered.splice(Math.min(Math.max(index, 0), ordered.length), 0, entry.key)
    const orderKey = activeOrderKeyFor(entry.key, ordered)

    // The drop's manual position is part of the arrangement the un-archive leaves behind, so a late archive
    // confirmation cannot restore the pre-drop order.
    const after = orderKey
      ? (arrangement: T3Arrangement) => ({
          ...arrangement,
          local: { ...arrangement.local, activeOrderKey: orderKey },
        })
      : undefined

    if (source === "pinned") unpin(entry)
    else if (source === "settled") unsettle(entry, after)
    else if (source === "snoozed") wake(entry)

    if (!orderKey) return

    state.setActiveOrder(entry.key, orderKey)
  }

  function finishDrag(source: string, target: string) {
    const entry = entryByKey().get(source)
    const from = sectionByKey().get(source)

    if (!entry || !from || from === "working") return

    const zone = target.startsWith("zone:") ? target.slice("zone:".length) : undefined
    const to = zone ? (zone.startsWith("active") ? "active" : zone) : sectionByKey().get(target)

    if (to !== "pinned" && to !== "active" && to !== "settled") return

    applyDrop(entry, from, to, zone, target, source)
  }

  function applyDrop(
    entry: T3Entry,
    from: "pinned" | "active" | "working" | "snoozed" | "settled",
    to: "pinned" | "active" | "settled",
    zone: string | undefined,
    target: string,
    source: string,
  ) {
    if (to === "pinned") {
      const index = zone === "pinned" ? 0 : pinnedKeys().indexOf(target)
      const pinIndex = index === -1 ? 0 : index

      // Pinned never holds a snoozed or archived row. A cross-section drop wakes or un-settles it first, as the
      // target section implied. The un-archive's arrangement already includes the drop's Pinned placement, so the
      // late confirmation cannot move the row back to Active.
      if (from === "snoozed") state.wake(entry.key)
      else if (from === "settled")
        archive(entry, false, {
          silent: true,
          after: (arrangement) => ({ ...arrangement, pin: { pinned: true, pinIndex } }),
        })

      if (from === "pinned") {
        const keys = pinnedKeys()

        if (index !== -1) movePinnedTo(keys, arrayMove([...keys], keys.indexOf(source), index))

        return
      }

      return pinAt(entry, pinIndex)
    }

    if (to === "settled") {
      if (from !== "settled") settle(entry)

      return
    }

    if (from === "active") {
      const keys = activeKeys()
      const index = activeDropIndex(keys, zone, target)

      if (index !== -1)
        moveActiveTo(source, arrayMove([...keys], keys.indexOf(source), Math.min(index, keys.length - 1)))

      return
    }

    moveToActive(entry, Math.max(activeDropIndex(activeKeys(), zone, target), 0))
  }

  const attachFiles = async (entry: T3Entry, files: readonly File[]) => {
    if (files.length === 0) return

    const project = entry.ctx.projects.forSession(entry.session)
    const directory = project?.worktree ?? entry.session.location.directory
    const tab = tabs.addSessionTab({ server: entry.server, sessionId: entry.session.id })

    tabs.select(tab)
    projectSessions.openProjectSession(entry.conn, directory, entry.session, { preview: false })

    const prompt = createTabComposerState(tabs, tab, entry.ctx.sdk.scope, {
      dir: base64Encode(directory),
      id: entry.session.id,
    })

    try {
      await prompt.ready.promise
      const info = await entry.ctx.sdk.api.server.info()
      const api = createApiForServer({ server: entry.ctx.sdk.http, fetch: globalThis.fetch })

      const attachments = await Promise.all(
        files.map(async (file) => {
          const written = await api.experimental.file.write({
            location: { directory },
            path: `${info.paths.tmp}/uploads/${uuid()}/${file.name}`,
            payload: file,
          })

          return {
            type: "path" as const,
            id: uuid(),
            filename: file.name,
            mime: file.type || "application/octet-stream",
            path: written.data.path,
          }
        }),
      )

      prompt.set([...prompt.current(), ...attachments])
    } catch {
      showToast({
        variant: "error",
        title: language.t("sidebar.t3.attach.failed"),
        description: language.t("common.requestFailed"),
      })
    }
  }

  function DropBoundary(props: { id: string; label: string }) {
    return (
      <div data-t3-dropzone={props.id} class="relative h-0 shrink-0">
        <Show when={dragging()}>
          <div
            class="pointer-events-none absolute inset-x-2 top-0 z-20 flex h-4 items-center gap-2 text-[10px] font-medium"
            classList={{
              "text-v2-text-text-base": dragTarget() === props.id,
              "text-v2-text-text-faint": dragTarget() !== props.id,
            }}
          >
            <span class="shrink-0">{props.label}</span>
            <span
              aria-hidden="true"
              class="h-px flex-1"
              classList={{
                "bg-v2-border-border-focus": dragTarget() === props.id,
                "bg-v2-border-border-muted": dragTarget() !== props.id,
              }}
            />
          </div>
        </Show>
      </div>
    )
  }

  const moveSearch = (step: -1 | 1) => {
    const keys = searchRowKeys()

    if (keys.length === 0) return

    const current = searchIndex()
    const next = current < 0 ? (step > 0 ? 0 : keys.length - 1) : (current + step + keys.length) % keys.length

    setSearchIndex(next)
    const element = rowRefs.get(keys[next] ?? "")?.querySelector<HTMLElement>("[data-t3-row]")

    element?.focus()
    element?.scrollIntoView({ behavior: "instant", block: "nearest" })
  }

  const keyForSelection = () => selection.anchor

  const findInThreadFor = (entry: T3Entry) => {
    findInThread.request({ server: entry.server, sessionID: entry.session.id })
    openEntry(entry)
  }

  const regenerateTitle = (entry: T3Entry) => {
    if (regenerating[entry.key]) return

    setRegenerating(entry.key, true)
    void entry.ctx.sdk.api.session.update({ sessionID: entry.session.id, title: "" }).then(
      () => setRegenerating(entry.key, false),
      () => {
        setRegenerating(entry.key, false)
        showToast({
          title: language.t("common.requestFailed"),
          description: language.t("sidebar.t3.regenerateTitle"),
        })
      },
    )
  }

  function SessionRow(input: {
    rowKey: string
    section: "pinned" | "active" | "working" | "snoozed" | "settled"
    shortcut?: () => number | undefined
  }) {
    const [preview, setPreview] = createSignal(false)
    let previewTimer: ReturnType<typeof setTimeout> | undefined
    let rowElement: HTMLDivElement | undefined
    let findNavigates = false

    const dismissPreview = () => {
      clearTimeout(previewTimer)
      setPreview(false)
    }

    onCleanup(() => clearTimeout(previewTimer))

    const row = () => rowByKey().get(input.rowKey)

    const entry = () => entryByKey().get(input.rowKey)

    const section = () => (row()?.input.archived ? "settled" : input.section)

    // Ctrl-click is the row-level Settle toggle: archive an open row, or return a settled row to Active through the
    // same optimistic archive path as the menu and the row action.
    const toggleSettle = () => {
      const value = entry()

      if (!value) return

      if (row()?.input.archived) unsettle(value)
      else settle(value)
    }

    const isPinned = () => {
      const value = entry()

      return !!value && pinned(value)
    }

    const status = () => row()?.state.status ?? "ready"

    const snoozeStatus = () => {
      const value = status()

      return value === "woke" ? ("ready" as const) : value
    }

    const project = () => {
      const value = entry()

      return value ? value.ctx.projects.forSession(value.session) : undefined
    }

    const projectName = () => {
      const value = entry()

      if (!value) return
      const current = project()

      if (current) return displayName(current)
      const parts = value.session.location.directory.split(/[\\/]/).filter(Boolean)

      return parts.at(-1)
    }

    const environmentLabel = () => {
      const value = entry()

      if (!value || servers.list.length <= 1) return
      const conn = servers.list.find((item) => ServerConnection.key(item) === value.server)

      return conn ? servers.tag(conn) : undefined
    }

    const projectID = () => entry()?.session.projectID ?? ""

    const branch = () => {
      const value = entry()

      return value ? value.ctx.data.location.vcs.info(value.session.location)?.branch.current : undefined
    }

    // T3 reads the row's branch from the environment. OpenCode exposes it per Location, so the preview asks for it
    // once when it opens and shows it as soon as the cached VCS answer arrives.
    createEffect(() => {
      if (!preview()) return
      const value = entry()

      if (!value || !project()?.vcs) return
      void value.ctx.data.location.vcs.sync(value.session.location).catch(() => undefined)
    })

    const scopedToProject = () => {
      const scope = state.scope()

      return scope.length === 1 && scope[0] === projectID()
    }

    const filterByProject = () => setProjectScope(scopedToProject() ? [] : [projectID()])

    const details = () =>
      [projectName(), environmentLabel(), t3ModelLabel(entry()?.session.model)].filter(Boolean).join(" · ")

    const card = () => section() !== "snoozed" && section() !== "settled"

    const isOpen = () => {
      const value = entry()

      return !!value && !!openTab(value)
    }

    const menu = () => {
      const value = entry()

      if (!value) return null

      const archived = !!row()?.state.archived
      const snoozed = !!row()?.state.snoozed
      const presets = snoozeOptions()

      return (
        <>
          <Menu.Item onSelect={() => (isPinned() ? unpin(value) : pin(value))}>
            {language.t(isPinned() ? "sidebar.recent.unpin" : "sidebar.recent.pin")}
          </Menu.Item>
          <Menu.Item onSelect={filterByProject}>
            {language.t(scopedToProject() ? "sidebar.t3.scope.showAll" : "sidebar.t3.scope.filter", {
              project: projectName() ?? projectID(),
            })}
          </Menu.Item>
          <Show
            when={archived}
            fallback={
              <Show
                when={canSnooze(snoozeStatus())}
                fallback={<Menu.Item disabled>{language.t("sidebar.t3.snooze.label")}</Menu.Item>}
              >
                <>
                  <Menu.Separator />
                  <Key each={presets} by={(preset) => preset.id}>
                    {(preset) => (
                      <Menu.Item onSelect={() => snooze(value, preset().until)}>
                        <span class="flex min-w-0 flex-1 items-center justify-between gap-3">
                          <span class="truncate">{language.t(preset().labelKey)}</span>
                          <Show when={preset().until < new Date(8.64e15).getTime()}>
                            <span class="shrink-0 text-[11px] text-v2-text-text-faint">
                              {new Date(preset().until).toLocaleTimeString(undefined, {
                                hour: "numeric",
                                minute: "2-digit",
                              })}
                            </span>
                          </Show>
                        </span>
                      </Menu.Item>
                    )}
                  </Key>
                  <Menu.Item onSelect={() => customSnooze(value)}>{language.t("sidebar.t3.snooze.custom")}</Menu.Item>
                  <Show when={snoozed}>
                    <Menu.Item onSelect={() => wake(value)}>{language.t("sidebar.t3.wakeNow")}</Menu.Item>
                  </Show>
                </>
              </Show>
            }
          >
            <Menu.Item onSelect={() => wake(value)}>{language.t("sidebar.t3.wakeNow")}</Menu.Item>
          </Show>
          <Menu.Item onSelect={() => (archived ? unsettle(value) : settle(value))}>
            {language.t(archived ? "sidebar.t3.unsettle" : "sidebar.t3.settle")}
          </Menu.Item>
          <Menu.Separator />
          <Menu.Item onSelect={() => rename(value)}>{language.t("common.rename")}</Menu.Item>
          <Menu.Item disabled={regenerating[value.key]} onSelect={() => regenerateTitle(value)}>
            {language.t(regenerating[value.key] ? "sidebar.t3.regenerating" : "sidebar.t3.regenerateTitle")}
          </Menu.Item>
          <Menu.Item
            onSelect={() => {
              findNavigates = true
              findInThreadFor(value)
            }}
          >
            {language.t("sidebar.t3.find")}
          </Menu.Item>
          <SessionReadMenuItem server={value.server} session={value.session} />
          <Show when={section() === "pinned"}>
            <Menu.Separator />
            <Menu.Item disabled={!canMovePin(value, -1)} onSelect={() => movePin(value, -1)}>
              {language.t("sidebar.recent.moveUp")}
            </Menu.Item>
            <Menu.Item disabled={!canMovePin(value, 1)} onSelect={() => movePin(value, 1)}>
              {language.t("sidebar.recent.moveDown")}
            </Menu.Item>
          </Show>
          <Show when={section() === "active"}>
            <Menu.Separator />
            <Menu.Item disabled={!canMoveActive(value, -1)} onSelect={() => moveActive(value, -1)}>
              {language.t("sidebar.recent.moveUp")}
            </Menu.Item>
            <Menu.Item disabled={!canMoveActive(value, 1)} onSelect={() => moveActive(value, 1)}>
              {language.t("sidebar.recent.moveDown")}
            </Menu.Item>
          </Show>
          <Menu.Separator />
          <SessionCopyMenu server={value.server} session={value.session} />
          <Menu.Item onSelect={() => void copyPath(value)}>{language.t("sidebar.t3.copyPath")}</Menu.Item>
          <Show when={isOpen()}>
            <Menu.Separator />
            <Menu.Item onSelect={() => closeTab(value)}>{language.t("common.closeTab")}</Menu.Item>
          </Show>
          <Menu.Separator />
          <Menu.Item onSelect={() => remove(value)}>{language.t("common.delete")}…</Menu.Item>
        </>
      )
    }

    const snoozeButton = () => {
      const value = entry()

      if (!value) return

      return (
        <Menu>
          <Menu.Trigger
            as="button"
            type="button"
            aria-label={language.t("sidebar.t3.snooze.label")}
            class="flex size-5 items-center justify-center rounded-[4px] text-v2-icon-icon-muted hover:text-v2-text-text-base focus-visible:-outline-offset-2"
            onPointerDown={(event) => {
              event.preventDefault()
              event.stopPropagation()
            }}
            onClick={(event) => event.stopPropagation()}
          >
            <Icon name="clock" class="size-3.5" />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Content>
              <Key each={snoozeOptions()} by={(preset) => preset.id}>
                {(preset) => (
                  <Menu.Item onSelect={() => snooze(value, preset().until)}>
                    <span class="flex min-w-0 flex-1 items-center justify-between gap-3">
                      <span class="truncate">{language.t(preset().labelKey)}</span>
                      <span class="shrink-0 text-[11px] text-v2-text-text-faint">
                        {preset().until >= 8.64e15
                          ? ""
                          : new Date(preset().until).toLocaleTimeString(undefined, {
                              hour: "numeric",
                              minute: "2-digit",
                            })}
                      </span>
                    </span>
                  </Menu.Item>
                )}
              </Key>
              <Menu.Separator />
              <Menu.Item onSelect={() => customSnooze(value)}>{language.t("sidebar.t3.snooze.custom")}</Menu.Item>
            </Menu.Content>
          </Menu.Portal>
        </Menu>
      )
    }

    const value = () => entry()!
    const current = () => row()!

    // The preview is a floating overlay in the shell, so it opens on the inline-end side and stays inside the window.
    const previewPlacement = () => {
      const rect = rowElement?.getBoundingClientRect()
      const width = 260
      const gap = 8
      const rtl = getComputedStyle(rowElement ?? document.documentElement).direction === "rtl"

      return {
        top: `${Math.max(8, Math.min(rect?.top ?? 8, window.innerHeight - 150))}px`,
        left: `${
          rtl
            ? Math.max(8, (rect?.left ?? 0) - width - gap)
            : Math.min((rect?.right ?? 0) + gap, window.innerWidth - width - 12)
        }px`,
      }
    }

    return (
      <Show when={entry()}>
        <Menu.Context modal={false}>
          <Menu.Context.Trigger
            as="div"
            role="button"
            tabIndex={0}
            ref={(element) => {
              rowElement = element
            }}
            data-t3-row={current().input.key}
            data-section={section()}
            data-status={status()}
            data-woke={current().state.woke ? "" : undefined}
            data-active={routeKey() === current().input.key ? "" : undefined}
            data-selected={selected(current().input.key) ? "" : undefined}
            data-search-highlighted={
              searchIndex() >= 0 && searchRowKeys()[searchIndex()] === current().input.key ? "" : undefined
            }
            data-dragging={dragSource() === current().input.key ? "" : undefined}
            data-drop-target={dragTarget() === current().input.key ? "" : undefined}
            data-file-drop-target={fileTarget() === current().input.key ? "" : undefined}
            data-sweep={sweep.action && sweep.keys.includes(current().input.key) ? sweep.action : undefined}
            onDragEnter={(event) => {
              if (!event.dataTransfer?.types.includes("Files")) return
              event.preventDefault()
              setFileTarget(current().input.key)
            }}
            onDragOver={(event) => {
              if (!event.dataTransfer?.types.includes("Files")) return
              event.preventDefault()
              event.dataTransfer.dropEffect = "copy"
            }}
            onDragLeave={(event) => {
              if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return

              if (fileTarget() === current().input.key) setFileTarget(undefined)
            }}
            onDrop={(event) => {
              const files = Array.from(event.dataTransfer?.files ?? [])

              if (files.length === 0) return
              event.preventDefault()
              event.stopPropagation()
              setFileTarget(undefined)
              void attachFiles(value(), files)
            }}
            aria-label={rowLabel(value(), status(), isPinned(), language)}
            aria-current={routeKey() === current().input.key ? "page" : undefined}
            class="group/row relative flex w-full min-w-0 shrink-0 select-none items-center gap-1.5 overflow-hidden rounded-[6px] ps-1.5 pe-1.5 text-start text-[13px] leading-[var(--line-height-compact)] focus-visible:-outline-offset-2"
            classList={{
              "h-8": !card(),
              "h-10": card(),
              "bg-v2-overlay-simple-overlay-pressed text-v2-text-text-base": selected(current().input.key),
              "bg-v2-background-bg-layer-02 text-v2-text-text-base":
                searchIndex() >= 0 && searchRowKeys()[searchIndex()] === current().input.key,
              "bg-v2-overlay-simple-overlay-hover text-v2-text-text-base":
                routeKey() === current().input.key && !selected(current().input.key),
              "text-v2-text-text-faint hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base":
                routeKey() !== current().input.key && !selected(current().input.key),
            }}
            onPointerDown={(event) => {
              dismissPreview()

              if (event.button !== 0) return

              if (event.target instanceof Element && event.target.closest("button, a, input, [contenteditable]")) return

              ctrlContextToggled = false

              // Ctrl is the Settle toggle, so it must not start a range sweep, drag or selection.
              if (event.ctrlKey) return

              if (event.shiftKey) {
                event.preventDefault()
                setSelection({ keys: selection.keys, anchor: keyForSelection(), sweeping: true })
                selectRange(current().input.key)

                return
              }

              // Cmd and Alt are the additive-selection modifiers now that Ctrl settles.
              if (event.metaKey || event.altKey) return

              suppressClick = false
              pendingDrag = { key: current().input.key, x: event.clientX, y: event.clientY }
            }}
            onPointerEnter={(event) => {
              if (selection.sweeping) selectRange(current().input.key)

              if (event.pointerType !== "mouse" || dragging() || sweep.action || selection.sweeping) return

              clearTimeout(previewTimer)
              previewTimer = setTimeout(() => {
                if (!dragging() && !sweep.action) setPreview(true)
              }, 500)
            }}
            onPointerLeave={() => {
              dismissPreview()
            }}
            onContextMenu={(event) => {
              if (!event.ctrlKey) return

              // macOS reports Ctrl-click as a secondary click. Toggle Settle here instead of opening the row menu, and
              // leave the real (non-Ctrl) secondary click to the menu.
              event.preventDefault()
              event.stopPropagation()
              ctrlContextToggled = true
              toggleSettle()
            }}
            onClick={(event) => {
              if (sweepClickSuppressed) {
                sweepClickSuppressed = false
                event.preventDefault()

                return
              }

              if (suppressClick) {
                event.preventDefault()
                suppressClick = false

                return
              }

              // A Ctrl-click on macOS can arrive as a context menu followed by a click that has no Ctrl modifier. The
              // context handler already toggled Settle, so swallow the trailing click instead of navigating.
              if (ctrlContextToggled) {
                ctrlContextToggled = false
                event.preventDefault()
                event.stopPropagation()

                return
              }

              if (event.ctrlKey) {
                event.preventDefault()
                event.stopPropagation()
                toggleSettle()

                return
              }

              if (event.metaKey || event.altKey) {
                event.preventDefault()
                toggleSelected(current().input.key)

                return
              }

              if (event.shiftKey) {
                event.preventDefault()
                selectRange(current().input.key)

                return
              }

              clearSelection()
              openEntry(value())
            }}
            onDblClick={(event) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return

              if (event.target instanceof Element && event.target.closest("button, a, input, [contenteditable]")) return

              event.preventDefault()
              rename(value())
            }}
            onKeyDown={(event) => {
              if (event.target !== event.currentTarget) return

              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault()
                openEntry(value())
              }

              if (event.key === "F2") {
                event.preventDefault()
                rename(value())
              }
            }}
          >
            <span data-slot="t3-project" class="flex size-4 shrink-0 items-center justify-center">
              <Show
                when={input.shortcut?.()}
                fallback={
                  <Show
                    when={project()}
                    fallback={<span class="block size-3.5 rounded-[3px] border border-v2-border-border-muted" />}
                  >
                    {(current) => <ProjectIcon project={current()} />}
                  </Show>
                }
              >
                {(shortcut) => (
                  <kbd class="flex size-4 items-center justify-center rounded-[3px] bg-v2-background-bg-layer-02 text-[10px] leading-none tabular-nums text-v2-text-text-muted">
                    {shortcut()}
                  </kbd>
                )}
              </Show>
            </span>
            <div class="flex min-w-0 flex-1 flex-col justify-center">
              <span class="flex min-w-0 items-center gap-1.5">
                <span
                  class="min-w-0 flex-1 truncate"
                  dir="auto"
                  title={sessionTabTitle(value().session.title, language.t("session.tab.session"))}
                >
                  {sessionTabTitle(value().session.title, language.t("session.tab.session"))}
                </span>
                <Show when={isPinned()}>
                  <Icon name="pin" class="size-3 shrink-0 text-v2-icon-icon-muted" aria-hidden />
                </Show>
                <Show when={isOpen()}>
                  <span
                    role="img"
                    aria-label={language.t("sidebar.organize.openTab")}
                    title={language.t("sidebar.organize.openTab")}
                    class="size-1 shrink-0 rounded-full bg-v2-icon-icon-faint"
                  />
                </Show>
              </span>
              <Show when={card() && details()}>
                <span
                  class="min-w-0 truncate text-[11px] leading-[var(--line-height-compact)] text-v2-text-text-faint"
                  dir="auto"
                >
                  {details()}
                </span>
              </Show>
            </div>
            <span
              data-t3-status
              class="relative flex h-6 min-w-8 shrink-0 items-center justify-end text-[11px] tabular-nums text-v2-text-text-faint transition-opacity"
            >
              <Show
                when={current().state.woke}
                fallback={
                  <Show
                    when={status() === "working"}
                    fallback={
                      <Show
                        when={
                          status() === "approval" ||
                          status() === "input" ||
                          status() === "failed" ||
                          status() === "done"
                        }
                        fallback={
                          <Show
                            when={current().state.snoozed && current().state.snoozedUntil !== undefined}
                            fallback={
                              <span>
                                {relativeTime(
                                  current().state.archived
                                    ? (current().input.archived ?? current().input.updated)
                                    : current().input.updated,
                                  clock(),
                                )}
                              </span>
                            }
                          >
                            <span class="inline-flex items-center gap-1">
                              <Icon name="clock" class="size-3" aria-hidden />
                              {snoozeWakeLabel(current().state.snoozedUntil!, clock())}
                            </span>
                          </Show>
                        }
                      >
                        <span class="inline-flex items-center gap-1">
                          <span class={`size-1.5 rounded-full ${statusDot(status())}`} aria-hidden />
                          <span class="sr-only">{language.t(STATUS_LABEL[status()])}</span>
                          <span aria-hidden>
                            {relativeTime(
                              current().state.archived
                                ? (current().input.archived ?? current().input.updated)
                                : current().input.updated,
                              clock(),
                            )}
                          </span>
                        </span>
                      </Show>
                    }
                  >
                    <ActivityRing width={14} height={14} />
                  </Show>
                }
              >
                <button
                  type="button"
                  aria-label={language.t("sidebar.t3.woke.dismiss")}
                  class="inline-flex items-center gap-1 rounded-[4px] px-0.5 text-v2-state-fg-warning hover:underline focus-visible:-outline-offset-2"
                  onPointerDown={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                  }}
                  onClick={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    dismissWoke(value())
                  }}
                >
                  <Icon name="clock" class="size-3" aria-hidden />
                  {language.t("sidebar.t3.status.woke")}
                </button>
              </Show>
            </span>
            <span
              data-t3-actions
              class="absolute inset-y-0 end-0 z-10 flex items-center gap-0.5 rounded-e-[6px] bg-v2-background-bg-deep ps-4"
              onPointerEnter={dismissPreview}
              onPointerDown={dismissPreview}
            >
              <IconButton
                size="small"
                variant="ghost-muted"
                icon={<Icon name="pin" />}
                aria-label={language.t(isPinned() ? "sidebar.recent.unpin" : "sidebar.recent.pin")}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation()
                  isPinned() ? unpin(value()) : pin(value())
                }}
              />
              <Show
                when={
                  (section() === "active" || section() === "pinned") &&
                  status() !== "working" &&
                  status() !== "approval" &&
                  status() !== "input"
                }
              >
                {snoozeButton()}
              </Show>
              <Show
                when={section() === "settled"}
                fallback={
                  <IconButton
                    size="small"
                    variant="ghost-muted"
                    data-action={section() === "snoozed" ? "t3-wake" : "t3-settle"}
                    icon={<Icon name={section() === "snoozed" ? "clock" : "circle-check"} />}
                    aria-label={language.t(section() === "snoozed" ? "sidebar.t3.wakeNow" : "sidebar.t3.settle")}
                    onPointerDown={(event) => {
                      event.stopPropagation()
                      startActionSweep(value(), section() === "snoozed" ? "wake" : "settle", event)
                    }}
                    onClick={(event) =>
                      actionClick(event, () => (section() === "snoozed" ? wake(value()) : settle(value())))
                    }
                  />
                }
              >
                <IconButton
                  size="small"
                  variant="ghost-muted"
                  icon={<Icon name="circle-check" />}
                  aria-label={language.t("sidebar.t3.unsettle")}
                  onPointerDown={(event) => {
                    event.stopPropagation()
                    startActionSweep(value(), "unsettle", event)
                  }}
                  onClick={(event) => actionClick(event, () => unsettle(value()))}
                />
              </Show>
              <Menu>
                <Menu.Trigger
                  as="button"
                  type="button"
                  aria-label={language.t("sidebar.t3.rowMenu")}
                  class="flex size-5 items-center justify-center rounded-[4px] text-v2-icon-icon-muted hover:text-v2-text-text-base focus-visible:-outline-offset-2"
                  onPointerDown={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                  }}
                  onClick={(event) => event.stopPropagation()}
                >
                  <Icon name="outline-dots" class="size-3.5" />
                </Menu.Trigger>
                <Menu.Portal>
                  <Menu.Content
                    onCloseAutoFocus={(event) => {
                      if (!findNavigates) return

                      // Find opens another screen's search; restoring focus to this row would take it back out.
                      findNavigates = false
                      event.preventDefault()
                    }}
                  >
                    {menu()}
                  </Menu.Content>
                </Menu.Portal>
              </Menu>
            </span>
          </Menu.Context.Trigger>
          <Show when={preview()}>
            <Portal>
              <div
                data-t3-preview
                aria-hidden="true"
                class="pointer-events-none fixed z-50 w-[260px] max-w-[calc(100vw-24px)] rounded-[8px] border border-v2-border-border-muted bg-v2-background-bg-deep p-2.5 text-[12px] leading-[var(--line-height-compact)] shadow-[var(--v2-elevation-floating)]"
                style={previewPlacement()}
              >
                <div class="mb-1 flex items-center gap-2">
                  <span class="min-w-0 flex-1 truncate font-medium text-v2-text-text-base" dir="auto">
                    {sessionTabTitle(value().session.title, language.t("session.tab.session"))}
                  </span>
                  <Show when={status() !== "ready"}>
                    <span class="shrink-0 text-[11px] text-v2-text-text-muted">
                      {language.t(STATUS_LABEL[status()])}
                    </span>
                  </Show>
                </div>
                <Show when={projectName()}>
                  <div class="flex gap-2 text-v2-text-text-muted">
                    <span class="w-20 shrink-0 text-v2-text-text-faint">
                      {language.t("sidebar.t3.preview.project")}
                    </span>
                    <span class="flex min-w-0 flex-1 items-center gap-1.5">
                      <Show when={project()}>{(current) => <ProjectIcon project={current()} />}</Show>
                      <span class="min-w-0 truncate" dir="auto">
                        {projectName()}
                      </span>
                    </span>
                  </div>
                </Show>
                <Show when={branch()}>
                  {(value) => (
                    <div class="flex gap-2 text-v2-text-text-muted">
                      <span class="w-20 shrink-0 text-v2-text-text-faint">
                        {language.t("sidebar.t3.preview.branch")}
                      </span>
                      <span class="min-w-0 truncate" dir="ltr">
                        {value()}
                      </span>
                    </div>
                  )}
                </Show>
                <Show when={environmentLabel()}>
                  <div class="flex gap-2 text-v2-text-text-muted">
                    <span class="w-20 shrink-0 text-v2-text-text-faint">
                      {language.t("sidebar.t3.preview.environment")}
                    </span>
                    <span class="min-w-0 truncate">{environmentLabel()}</span>
                  </div>
                </Show>
                <Show when={t3ModelLabel(value().session.model) || value().session.agent}>
                  <div class="flex gap-2 text-v2-text-text-muted">
                    <span class="w-20 shrink-0 text-v2-text-text-faint">{language.t("sidebar.t3.preview.model")}</span>
                    <span class="min-w-0 truncate">{t3ModelLabel(value().session.model) ?? value().session.agent}</span>
                  </div>
                </Show>
                <div class="flex gap-2 text-v2-text-text-muted">
                  <span class="w-20 shrink-0 text-v2-text-text-faint">{language.t("sidebar.t3.preview.activity")}</span>
                  <span>{relativeTime(current().input.updated, clock())}</span>
                </div>
                <div class="mt-1 flex gap-2 text-v2-text-text-faint">
                  <span class="w-20 shrink-0">{language.t("sidebar.t3.preview.path")}</span>
                  <span class="min-w-0 truncate font-mono [direction:ltr]" dir="ltr">
                    {value().session.location.directory}
                  </span>
                </div>
              </div>
            </Portal>
          </Show>
          <Menu.Context.Portal>
            <Menu.Context.Content>{menu()}</Menu.Context.Content>
          </Menu.Context.Portal>
        </Menu.Context>
      </Show>
    )
  }

  const renderKeys = (keys: readonly string[], section: "pinned" | "active" | "working" | "snoozed" | "settled") => (
    <Key each={keys} by={(key) => key}>
      {(key) => (
        <div
          ref={(element) => {
            rowRefs.set(key(), element)
            onCleanup(() => rowRefs.get(key()) === element && rowRefs.delete(key()))
          }}
        >
          <SessionRow rowKey={key()} section={section} shortcut={() => shortcutOf(key())} />
        </div>
      )}
    </Key>
  )

  return (
    <div
      ref={(element) => {
        createResizeObserver(element, () => setRailHeight(element.getBoundingClientRect().height))
      }}
      class="flex min-h-0 flex-1 flex-col"
      data-component="t3-sidebar"
    >
      <div class="flex shrink-0 flex-col gap-1.5 pb-1">
        <Show when={projectOptions().length > 0}>
          <Menu>
            <Menu.Trigger
              as="button"
              type="button"
              data-action="t3-project-scope"
              aria-label={language.t("sidebar.t3.scope.label", { scope: scopeLabel() })}
              class="flex h-7 w-full min-w-0 items-center gap-1.5 rounded-[6px] px-1.5 text-start text-[12px] leading-[var(--line-height-compact)] text-v2-text-text-muted hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base focus-visible:-outline-offset-2"
            >
              <Show
                when={
                  state.scope().length === 1
                    ? projectOptions().find((project) => project.id === state.scope()[0])
                    : undefined
                }
                fallback={<Icon name="file-tree" class="shrink-0 text-v2-icon-icon-muted" />}
              >
                {(project) => (
                  <Show
                    when={source
                      .connections()
                      .flatMap((item) => item.ctx.projects.list())
                      .find((item) => item.id === project().id)}
                  >
                    {(value) => <ProjectIcon project={value()} />}
                  </Show>
                )}
              </Show>
              <span class="min-w-0 flex-1 truncate">{scopeLabel()}</span>
              <Icon name="chevron-down" class="shrink-0 text-v2-icon-icon-muted" />
            </Menu.Trigger>
            <Menu.Portal>
              <Menu.Content>
                <Menu.Item onSelect={() => setProjectScope([])}>{language.t("sidebar.t3.scope.all")}</Menu.Item>
                <Menu.Separator />
                <For each={projectOptions()}>
                  {(project) => (
                    <Menu.CheckboxItem
                      checked={state.scope().includes(project.id)}
                      onChange={(checked) =>
                        setProjectScope(
                          checked ? [...state.scope(), project.id] : state.scope().filter((id) => id !== project.id),
                        )
                      }
                    >
                      {project.label}
                    </Menu.CheckboxItem>
                  )}
                </For>
              </Menu.Content>
            </Menu.Portal>
          </Menu>
        </Show>
        <TextInput
          data-action="t3-sidebar-search"
          appearance="small"
          surface="invisible"
          leadingIcon={<Icon name="magnifying-glass" class="text-v2-icon-icon-muted" />}
          placeholder={language.t("sidebar.t3.search.placeholder")}
          aria-label={language.t("sidebar.t3.search.placeholder")}
          value={searchQuery()}
          showClearButton={!!searchQuery()}
          clearLabel={language.t("sidebar.t3.search.clear")}
          onClearClick={() => setSearchQuery("")}
          onInput={(event) => setSearchQuery(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault()
              setSearchQuery("")

              return
            }

            if ((event.key === "ArrowDown" || event.key === "ArrowUp") && searching()) {
              event.preventDefault()
              moveSearch(event.key === "ArrowDown" ? 1 : -1)

              return
            }

            if (event.key === "Enter" && searching()) {
              const entry = searchEntries()[searchIndex() >= 0 ? searchIndex() : 0]

              if (!entry) return
              event.preventDefault()
              openEntry(entry)
            }
          }}
        />
      </div>

      <div class="flex min-h-0 flex-1 flex-col overflow-y-auto pe-0.5 pb-3" data-scrollable>
        <Show when={!searching() && drafts().length > 0}>
          <div
            class="flex shrink-0 flex-col gap-px pb-1"
            role="group"
            aria-label={language.t("sidebar.t3.section.drafts")}
          >
            <For each={drafts()}>
              {(tab) => (
                <DraftRow
                  title={draftText(tab).split("\n")[0] || language.t("session.tab.session")}
                  active={draftSelected(tab)}
                  onOpen={() => tabs.select(tab)}
                  onDiscard={() => discardDraft(tab)}
                />
              )}
            </For>
          </div>
        </Show>

        <Show when={searching()}>
          <div class="flex min-h-0 flex-col gap-px" role="listbox" aria-label={language.t("sidebar.t3.search.results")}>
            <Show when={!source.searchState.loading && !source.searchState.failed && searchRowKeys().length === 0}>
              <p
                role="status"
                class="px-2 py-6 text-center text-[12px] leading-[var(--line-height-compact)] text-v2-text-text-faint"
              >
                {language.t("sidebar.t3.search.noResults")}
              </p>
            </Show>
            <Show when={source.searchState.loading && searchRowKeys().length === 0}>
              <div class="flex justify-center p-3">
                <Loader role="img" aria-label={language.t("common.loading")} />
              </div>
            </Show>
            <Show when={source.searchState.failed && searchRowKeys().length === 0}>
              <div class="flex flex-col items-center gap-2 p-3">
                <p class="text-center text-[12px] text-v2-text-text-faint">{language.t("sidebar.t3.search.failed")}</p>
                <Button variant="ghost-muted" size="small" onClick={() => source.search(searchQuery())}>
                  {language.t("common.retry")}
                </Button>
              </div>
            </Show>
            {renderKeys(searchRowKeys(), "active")}
            <Show when={source.searchState.more && searchRowKeys().length > 0}>
              <Button
                variant="ghost-muted"
                size="small"
                class="ms-1 w-full justify-start px-2 focus-visible:-outline-offset-2"
                onClick={source.loadMoreSearch}
              >
                {language.t("sidebar.t3.search.more")}
              </Button>
            </Show>
          </div>
        </Show>

        <Show when={!searching()}>
          <DropBoundary id="zone:pinned" label={language.t("sidebar.t3.section.pinned")} />
          <Show when={(sections().pinned?.length ?? 0) > 0}>
            <div role="group" aria-label={language.t("sidebar.t3.section.pinned")}>
              {renderKeys(pinnedKeys(), "pinned")}
            </div>
          </Show>

          <DropBoundary id="zone:active" label={language.t("sidebar.t3.section.active")} />
          <div role="group" aria-label={language.t("sidebar.t3.section.active")}>
            {renderKeys(activeKeys(), "active")}
          </div>
          <DropBoundary id="zone:active-end" label="" />

          <Show when={source.activeMore() && !source.loading()}>
            <Button
              variant="ghost-muted"
              size="small"
              class="ms-1 w-full justify-start px-2 focus-visible:-outline-offset-2"
              onClick={() => {
                source.loadMoreActive()
              }}
            >
              {language.t("sidebar.t3.moreSessions")}
            </Button>
          </Show>

          <Show when={!source.loading() && allEntries().length === 0 && drafts().length === 0}>
            <EmptyState onNew={() => props.onNewSession()} />
          </Show>

          <Show when={!source.loading() && visibleEntries().length === 0 && state.scope().length > 0}>
            <div class="flex flex-col items-center gap-2 px-2 py-6 text-center">
              <p class="text-[12px] leading-[var(--line-height-compact)] text-v2-text-text-faint">
                {language.t("sidebar.t3.scope.empty")}
              </p>
              <Button variant="ghost-muted" size="small" onClick={() => setProjectScope([])}>
                {language.t("sidebar.t3.scope.showAll")}
              </Button>
            </div>
          </Show>
        </Show>

        <Show when={!searching() && source.failed()}>
          <div class="flex justify-center p-2">
            <Button variant="ghost-muted" size="small" onClick={source.retry}>
              {language.t("common.retry")}
            </Button>
          </div>
        </Show>
      </div>

      <Show when={!searching()}>
        <div
          data-t3-shelf-dock
          class="flex min-h-0 shrink-0 flex-col gap-0.5 overflow-hidden pt-1"
          style={{ "max-height": shelfDockCap() > 0 ? `${shelfDockCap()}px` : undefined }}
        >
          <Show when={(sections().snoozed?.length ?? 0) > 0}>
            <div data-shelf-section="snoozed" class="flex min-h-0 flex-col">
              <Show when={snoozedVisibleKeys().length > 0}>
                <div
                  data-shelf-body="snoozed"
                  data-scrollable
                  class="min-h-0 overflow-y-auto"
                  style={{ "max-height": shelfBodyCap() }}
                >
                  {renderKeys(snoozedVisibleKeys(), "snoozed")}
                </div>
              </Show>
              <ShelfHeader
                shelf="snoozed"
                label={language.t("sidebar.t3.section.snoozed")}
                count={sections().snoozed?.length ?? 0}
                expanded={shelfExpanded("snoozed")}
                onToggle={() => state.toggleShelf("snoozed")}
              />
            </div>
          </Show>

          <Show when={(sections().working?.length ?? 0) > 0}>
            <div data-shelf-section="working" class="flex min-h-0 flex-col">
              <Show when={workingVisibleKeys().length > 0}>
                <div
                  data-shelf-body="working"
                  data-scrollable
                  class="min-h-0 overflow-y-auto"
                  style={{ "max-height": shelfBodyCap() }}
                >
                  {renderKeys(workingVisibleKeys(), "working")}
                </div>
              </Show>
              <ShelfHeader
                shelf="working"
                label={language.t("sidebar.t3.section.working")}
                count={sections().working?.length ?? 0}
                expanded={shelfExpanded("working")}
                working
                badge
                onToggle={() => state.toggleShelf("working")}
              />
            </div>
          </Show>

          <div data-shelf-section="settled" class="flex min-h-0 flex-col">
            <Show
              when={
                settledVisibleKeys().length > 0 ||
                (shelfExpanded("settled") && (hiddenSettled() > 0 || source.archivedMore()))
              }
            >
              <div
                data-shelf-body="settled"
                data-scrollable
                class="min-h-0 overflow-y-auto"
                style={{ "max-height": shelfBodyCap() }}
              >
                {renderKeys(settledVisibleKeys(), "settled")}
                <Show when={shelfExpanded("settled") && (hiddenSettled() > 0 || source.archivedMore())}>
                  <Button
                    variant="ghost-muted"
                    size="small"
                    class="ms-1 w-full justify-start gap-1.5 px-2 focus-visible:-outline-offset-2"
                    onClick={() => {
                      setSettledLimit((value) => value + SETTLED_PAGE)
                      source.loadMoreArchived()
                    }}
                  >
                    <Icon name="chevron-down" class="shrink-0" />
                    {language.t("sidebar.t3.moreSettled", {
                      count: String(hiddenSettled() > 0 ? Math.min(hiddenSettled(), SETTLED_PAGE) : SETTLED_PAGE),
                    })}
                  </Button>
                </Show>
              </div>
            </Show>
            <ShelfHeader
              shelf="settled"
              label={language.t("sidebar.t3.section.settled")}
              count={sections().settled?.length ?? 0}
              more={source.archivedMore()}
              expanded={shelfExpanded("settled")}
              dropTarget={dragTarget}
              onToggle={() => state.toggleShelf("settled")}
            />
          </div>
        </div>
      </Show>

      <Show when={selection.keys.length > 0}>
        <div
          data-component="t3-selection-bar"
          class="flex shrink-0 flex-col gap-1 border-t border-v2-border-border-muted py-1.5"
        >
          <div class="flex items-center justify-between gap-2 px-1.5">
            <span class="text-[12px] leading-[var(--line-height-compact)] font-medium text-v2-text-text-base">
              {language.plural("sidebar.t3.selection.count", selection.keys.length)}
            </span>
            <button
              type="button"
              aria-label={language.t("sidebar.t3.selection.clear")}
              class="flex size-5 items-center justify-center rounded-[4px] text-v2-icon-icon-muted hover:text-v2-text-text-base focus-visible:-outline-offset-2"
              onClick={clearSelection}
            >
              <Icon name="close" class="size-3.5" />
            </button>
          </div>
          <div class="flex flex-wrap items-center gap-1 px-1.5">
            <Button size="small" variant="ghost-muted" onClick={bulkPin}>
              {language.t("sidebar.recent.pin")}
            </Button>
            <Show when={selectedEntries().some(pinned)}>
              <Button size="small" variant="ghost-muted" onClick={bulkUnpin}>
                {language.t("sidebar.recent.unpin")}
              </Button>
            </Show>
            <Button size="small" variant="ghost-muted" onClick={bulkSettle}>
              {language.t("sidebar.t3.settle")}
            </Button>
            <Show when={selectedEntries().some((entry) => entry.session.time.archived !== undefined)}>
              <Button size="small" variant="ghost-muted" onClick={bulkUnsettle}>
                {language.t("sidebar.t3.unsettle")}
              </Button>
            </Show>
            <Menu>
              <Menu.Trigger
                as={Button}
                size="small"
                variant="ghost-muted"
                disabled={snoozeableSelectedEntries().length === 0}
              >
                {language.t("sidebar.t3.snooze.label")}
              </Menu.Trigger>
              <Menu.Portal>
                <Menu.Content>
                  <Key each={snoozeOptions()} by={(preset) => preset.id}>
                    {(preset) => (
                      <Menu.Item onSelect={() => bulkSnooze(preset().until)}>{language.t(preset().labelKey)}</Menu.Item>
                    )}
                  </Key>
                  <Menu.Separator />
                  <Menu.Item onSelect={bulkCustomSnooze}>{language.t("sidebar.t3.snooze.custom")}</Menu.Item>
                </Menu.Content>
              </Menu.Portal>
            </Menu>
            <Show when={selectedEntries().some((entry) => state.snoozeOf(entry.key) !== undefined)}>
              <Button size="small" variant="ghost-muted" onClick={bulkWake}>
                {language.t("sidebar.t3.wakeNow")}
              </Button>
            </Show>
            <Button size="small" variant="ghost-muted" onClick={bulkRead}>
              {language.t("session.markRead")}
            </Button>
          </div>
        </div>
      </Show>

      <div class="flex shrink-0 items-center gap-1 border-t border-v2-border-border-muted pt-1.5">
        <Menu>
          <Menu.Trigger
            as="button"
            type="button"
            aria-label={language.t("sidebar.t3.options")}
            class="flex h-6 items-center gap-1 rounded-[4px] px-1.5 text-[12px] leading-[var(--line-height-compact)] text-v2-text-text-faint hover:text-v2-text-text-base focus-visible:-outline-offset-2"
          >
            <Icon name="outline-sliders" class="shrink-0" />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Content>
              <Menu.CheckboxItem checked={state.workingShelf()} onChange={(checked) => state.setWorkingShelf(checked)}>
                {language.t("sidebar.t3.options.workingShelf")}
              </Menu.CheckboxItem>
              <Menu.Separator />
              <Menu.Item
                onSelect={() =>
                  allEntries().forEach((entry) => {
                    const status = statusById().get(entry.key)?.status

                    if (status === "done" || status === "failed") markRead(entry)
                  })
                }
              >
                {language.t("sidebar.t3.options.markAllRead")}
              </Menu.Item>
              <Menu.Item onSelect={() => source.loadMoreActive()}>
                {language.t("sidebar.t3.options.loadMore")}
              </Menu.Item>
            </Menu.Content>
          </Menu.Portal>
        </Menu>
      </div>
    </div>
  )
}

function ShelfHeader(props: {
  shelf: T3Shelf
  label: string
  count: number
  /** The server still has hidden rows beyond the loaded page. */
  more?: boolean
  expanded: boolean
  working?: boolean
  /** A count pill, so the Working count stays readable while the shelf is collapsed. */
  badge?: boolean
  /** The current drag target id, so the Settled header can show its drop highlight. */
  dropTarget?: () => string | undefined
  onToggle: () => void
}) {
  return (
    <div
      data-t3-dropzone={props.shelf === "settled" ? "zone:settled" : undefined}
      class="group/shelf flex h-7 shrink-0 items-center rounded-[6px] pe-1"
      classList={{
        "bg-v2-overlay-simple-overlay-hover":
          props.shelf === "settled" && props.dropTarget?.() === `zone:${props.shelf}`,
      }}
      data-shelf={props.shelf}
      data-drop-target={props.shelf === "settled" && props.dropTarget?.() === `zone:${props.shelf}` ? "" : undefined}
    >
      <button
        type="button"
        aria-expanded={props.expanded}
        data-action={`t3-shelf-${props.shelf}`}
        class="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-[6px] bg-transparent px-2 text-start text-[12px] leading-[var(--line-height-compact)] font-medium text-v2-text-text-muted hover:text-v2-text-text-base focus-visible:-outline-offset-2"
        onClick={props.onToggle}
      >
        <Icon
          name="fill-triangle-down"
          class="size-3 shrink-0 text-v2-icon-icon-muted transition-transform motion-reduce:transition-none"
          classList={{ "-rotate-90 rtl:rotate-90": !props.expanded }}
        />
        <span class="min-w-0 truncate">{props.label}</span>
        <span
          class="shrink-0 tabular-nums"
          classList={{
            "inline-flex h-4 items-center rounded-[2px] bg-v2-background-bg-layer-03 px-1 text-[11px] leading-text-tight font-[530] text-v2-text-text-muted":
              !!props.badge,
            "font-normal text-v2-text-text-faint": !props.badge,
          }}
        >
          {props.count}
          {props.more ? "+" : ""}
        </span>
        <Show when={props.working && !props.expanded}>
          <ActivityRing width={12} height={12} />
        </Show>
      </button>
    </div>
  )
}

function DraftRow(props: { title: string; active: boolean; onOpen: () => void; onDiscard: () => void }) {
  const language = useLanguage()

  return (
    <div
      class="group/row relative flex h-8 w-full min-w-0 shrink-0 items-center gap-1.5 rounded-[6px] ps-1.5 pe-1.5 text-[13px] leading-[var(--line-height-compact)] focus-within:bg-v2-overlay-simple-overlay-hover hover:bg-v2-overlay-simple-overlay-hover"
      classList={{
        "bg-v2-overlay-simple-overlay-hover text-v2-text-text-base": props.active,
        "text-v2-text-text-faint": !props.active,
      }}
    >
      <button
        type="button"
        class="flex h-full min-w-0 flex-1 items-center gap-1.5 text-start focus-visible:-outline-offset-2"
        aria-current={props.active ? "page" : undefined}
        onClick={props.onOpen}
      >
        <span class="flex size-4 shrink-0 items-center justify-center">
          <Icon name="pencil-line" class="text-v2-icon-icon-muted" />
        </span>
        <span class="min-w-0 flex-1 truncate" dir="auto">
          {props.title}
        </span>
      </button>
      <IconButton
        size="small"
        variant="ghost-muted"
        icon={<Icon name="close" />}
        aria-label={language.t("sidebar.t3.draft.discard")}
        class="hover-reveal relative z-10 group-hover/row:opacity-100 focus-visible:opacity-100"
        onClick={props.onDiscard}
      />
    </div>
  )
}

function EmptyState(props: { onNew: () => void }) {
  const language = useLanguage()

  return (
    <div class="flex flex-col items-center gap-2 px-2 py-6 text-center">
      <p class="text-[12px] leading-[var(--line-height-compact)] text-v2-text-text-faint">
        {language.t("sidebar.t3.empty")}
      </p>
      <button
        type="button"
        class="inline-flex items-center gap-1.5 rounded-md border border-v2-border-border-base px-2.5 py-1 text-[11px] font-medium text-v2-text-text-muted transition-colors hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base focus-visible:-outline-offset-2"
        onClick={props.onNew}
      >
        <Icon name="plus" class="-mx-0.5 size-3" />
        {language.t("command.session.new")}
      </button>
    </div>
  )
}

function CustomSnoozeDialog(props: { onPick: (until: number) => void }) {
  const language = useLanguage()
  const dialog = useDialog()

  const initial = new Date(Date.now() + 60 * 60 * 1000)

  const [mode, setMode] = createSignal<"date" | "duration">("date")
  const [date, setDate] = createSignal(localDate(initial))
  const [time, setTime] = createSignal(localTime(initial))
  const [amount, setAmount] = createSignal("2")
  const [unit, setUnit] = createSignal<"minutes" | "hours" | "days">("hours")
  const [error, setError] = createSignal<string>()

  const submit = () => {
    const until =
      mode() === "date"
        ? customSnoozeUntil({ mode: "date", date: date(), time: time() }, Date.now())
        : customSnoozeUntil({ mode: "duration", amount: amount(), unit: unit() }, Date.now())

    if (until === undefined) {
      setError(language.t(mode() === "date" ? "sidebar.t3.snooze.error.date" : "sidebar.t3.snooze.error.duration"))

      return
    }

    props.onPick(until)
  }

  return (
    <Dialog fit>
      <DialogHeader hideClose>
        <DialogTitleGroup
          title={language.t("sidebar.t3.snooze.customTitle")}
          description={language.t("sidebar.t3.snooze.customDescription")}
        />
      </DialogHeader>
      <form
        class="contents"
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <DialogBody class="flex flex-col gap-3 px-4">
          <div class="flex items-center gap-1" role="group" aria-label={language.t("sidebar.t3.snooze.scheduleType")}>
            <Button
              type="button"
              variant={mode() === "date" ? "contrast" : "ghost"}
              size="small"
              onClick={() => {
                setMode("date")
                setError(undefined)
              }}
            >
              {language.t("sidebar.t3.snooze.dateAndTime")}
            </Button>
            <Button
              type="button"
              variant={mode() === "duration" ? "contrast" : "ghost"}
              size="small"
              onClick={() => {
                setMode("duration")
                setError(undefined)
              }}
            >
              {language.t("sidebar.t3.snooze.duration")}
            </Button>
          </div>
          <Show
            when={mode() === "date"}
            fallback={
              <div class="flex items-end gap-2">
                <label class="flex min-w-0 flex-1 flex-col gap-1 text-[12px] text-v2-text-text-muted">
                  {language.t("sidebar.t3.snooze.amount")}
                  <TextInput
                    appearance="small"
                    type="number"
                    min="1"
                    value={amount()}
                    onInput={(event) => {
                      setAmount(event.currentTarget.value)
                      setError(undefined)
                    }}
                  />
                </label>
                <div class="flex items-center gap-1" role="group" aria-label={language.t("sidebar.t3.snooze.unit")}>
                  <For each={["minutes", "hours", "days"] as const}>
                    {(value) => (
                      <Button
                        type="button"
                        variant={unit() === value ? "contrast" : "ghost"}
                        size="small"
                        onClick={() => {
                          setUnit(value)
                          setError(undefined)
                        }}
                      >
                        {language.t(`sidebar.t3.snooze.unit.${value}`)}
                      </Button>
                    )}
                  </For>
                </div>
              </div>
            }
          >
            <div class="grid grid-cols-2 gap-2">
              <label class="flex min-w-0 flex-col gap-1 text-[12px] text-v2-text-text-muted">
                {language.t("sidebar.t3.snooze.date")}
                <TextInput
                  appearance="small"
                  type="date"
                  value={date()}
                  min={localDate(new Date())}
                  onInput={(event) => {
                    setDate(event.currentTarget.value)
                    setError(undefined)
                  }}
                />
              </label>
              <label class="flex min-w-0 flex-col gap-1 text-[12px] text-v2-text-text-muted">
                {language.t("sidebar.t3.snooze.time")}
                <TextInput
                  appearance="small"
                  type="time"
                  value={time()}
                  onInput={(event) => {
                    setTime(event.currentTarget.value)
                    setError(undefined)
                  }}
                />
              </label>
            </div>
          </Show>
          <Show when={error()}>{(message) => <p class="text-[12px] text-v2-state-fg-danger">{message()}</p>}</Show>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => dialog.close()}>
            {language.t("common.cancel")}
          </Button>
          <Button type="submit" variant="contrast">
            {language.t("sidebar.t3.snooze.save")}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  )
}

function rowLabel(
  entry: T3Entry,
  status: T3Status | "woke",
  pinned: boolean,
  language: ReturnType<typeof useLanguage>,
) {
  const project = entry.ctx.projects.forSession(entry.session)

  const values = [
    sessionTabTitle(entry.session.title, language.t("session.tab.session")),
    status === "ready" ? undefined : language.t(STATUS_LABEL[status]),
    project ? displayName(project) : undefined,
    pinned ? language.t("sidebar.t3.section.pinned") : undefined,
  ]

  return values.filter(Boolean).join(", ")
}

function searchScore(entry: T3Entry, query: string) {
  const title = (entry.session.title ?? "").toLocaleLowerCase()
  const term = query.trim().toLocaleLowerCase()
  const path = entry.session.location.directory.toLocaleLowerCase()

  if (!term) return 0

  if (title === term) return 1000

  if (title.startsWith(term)) return 500

  if (title.includes(` ${term}`)) return 300

  if (title.includes(term)) return 100

  if (path.includes(term)) return 20

  return 0
}
