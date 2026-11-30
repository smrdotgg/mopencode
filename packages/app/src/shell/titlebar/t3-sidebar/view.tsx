import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, untrack } from "solid-js"
import { Key } from "@solid-primitives/keyed"
import { Accessibility, Feedback, PointerActivationConstraints } from "@dnd-kit/dom"
import { RestrictToVerticalAxis } from "@dnd-kit/abstract/modifiers"
import { DragDropProvider, PointerSensor } from "@dnd-kit/solid"
import { isSortable, useSortable } from "@dnd-kit/solid/sortable"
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
import { ServerConnection } from "@/runtime/server/registry"
import { useGlobal } from "@/runtime/server/runtime"
import { createSessionRowNavigation } from "@/shell/titlebar/tab-strip"
import { sessionTabTitle } from "@/shell/titlebar/tab-title"
import { DeleteSessionDialog } from "@/shell/titlebar/recent-sessions"
import { RenameDialog } from "@/shell/titlebar/project-session-row"
import { createSessionPins } from "@/shell/titlebar/sidebar-pins"
import { notifySessionTabsRemoved } from "@/shell/titlebar/session-events"
import { splitRecentSessionKey } from "@/shell/titlebar/recent-sessions-model"
import { ProjectIcon } from "@/shell/layout/project-icon"
import { SessionCopyMenu } from "@/session/session-copy-menu"
import { SessionReadMenuItem } from "@/session/session-read-menu-item"
import { sessionTreeIDs } from "@/session/requests/session-request-tree"
import { createDraftComposerState } from "@/composer/state"
import { isAttachment } from "@/composer/prompt-parts"
import { showToast } from "@/shell/notifications/toast"
import { setSidebarUnread } from "@/shell/sidebar-peek"
import { createProjectSessionActions } from "@/shell/tabs/project-sessions"
import { useLayout } from "@/shell/state/layout"
import { tabKey, useTabs, type DraftTab, type Tab } from "@/shell/tabs/tabs"
import { arrayMove } from "@/runtime/array-move"
import {
  activeOrderKeyBetween,
  activeOrderKeyOf,
  customSnoozeUntil,
  localDate,
  localTime,
  moveActiveOrder,
  observeWorking,
  partitionRows,
  relativeTime,
  snoozePresets,
  snoozeWakeLabel,
  t3Row,
  visibleShelfRows,
  type T3Row,
  type T3Shelf,
  type T3Status,
  type T3WorkingState,
} from "./model"
import { createT3SessionSource, type T3Entry } from "./source"
import { createT3State } from "./state"
import { useT3Status } from "./status"
import "./t3-sidebar.css"

const SETTLED_INITIAL = 10

const SETTLED_PAGE = 25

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

export function T3Sidebar(props: { currentTab: Tab | undefined; onNewSession: () => void }) {
  const language = useLanguage()
  const platform = usePlatform()
  const global = useGlobal()
  const tabs = useTabs()
  const layout = useLayout()
  const dialog = useDialog()
  const pins = createSessionPins()
  const source = createT3SessionSource()
  const state = createT3State()
  const statusFor = useT3Status()
  const projectSessions = createProjectSessionActions()

  const [searchQuery, setSearchQuery] = createSignal("")
  const [settledLimit, setSettledLimit] = createSignal(SETTLED_INITIAL)
  const [clock, setClock] = createSignal(Date.now())
  const [workingStates, setWorkingStates] = createSignal(new Map<string, T3WorkingState>())

  const clockTimer = setInterval(() => setClock(Date.now()), 1_000)

  onCleanup(() => clearInterval(clockTimer))

  createEffect(on(searchQuery, (query) => source.search(query), { defer: true }))

  const pinnedLoads = new Map<string, unknown>()

  // Archive and un-archive from the same row queue in order, so a fast Undo cannot reach the server first.
  const archiveRequests = new Map<string, Promise<unknown>>()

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

  // A plain function, not a memo: it is read by other memos and the search list, so a memo here only added a layer
  // that could hold a stale or empty value while the search results changed.
  const visibleEntries = () => {
    if (!searching()) return allEntries()

    const seen = new Set<string>()

    return [...allEntries(), ...searchEntries()].filter((entry) => {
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

  const returnedAt = (row: T3Row) => workingStates().get(row.input.key)?.returnedAt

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
      returnedAt,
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

  const archive = (entry: T3Entry, archived: boolean) => {
    const previousPinned = pinned(entry)
    const previousSnooze = state.snoozeOf(entry.key)
    const previousArchived = entry.session.time.archived

    const rememberArchived = (at: number | undefined) =>
      entry.ctx.data.session.remember({
        ...entry.session,
        time: { ...entry.session.time, archived: at },
      })

    // T3 moves the row at once; the server call follows. A failure restores the row and its arrangement.
    rememberArchived(archived ? Date.now() : undefined)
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

    const undo = () => {
      archive(entry, !archived)

      if (archived) {
        if (previousPinned) pins.pinTop(entry.server, entry.session.id)
        if (previousSnooze) state.setSnooze(entry.key, previousSnooze)
      }
    }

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
      () => undefined,
      () => {
        rememberArchived(previousArchived)
        source.setArchived(
          { ...entry, session: { ...entry.session, time: { ...entry.session.time, archived: previousArchived } } },
          previousArchived !== undefined,
        )

        if (archived) {
          if (previousPinned) pins.pinTop(entry.server, entry.session.id)
          if (previousSnooze) state.setSnooze(entry.key, previousSnooze)
        }

        showToast({
          title: language.t("common.requestFailed"),
          description: language.t(archived ? "sidebar.t3.toast.settleFailed" : "sidebar.t3.toast.unsettleFailed"),
        })
      },
    )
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

  const moveActiveTo = (current: readonly string[], next: readonly string[]) => {
    const moved = next.find((key, index) => key !== current[index])

    if (!moved) return

    const ordered = next.flatMap((key) => {
      const row = rowByKey().get(key)

      return row ? [row] : []
    })
    const index = ordered.findIndex((row) => row.input.key === moved)

    if (index === -1) return

    const before = ordered[index - 1]
    const after = ordered[index + 1]
    const orderKey = activeOrderKeyBetween(
      before ? activeOrderKeyOf(before) : null,
      after ? activeOrderKeyOf(after) : null,
    )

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

  const unsettle = (entry: T3Entry) => archive(entry, false)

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
      ...(workingRows() ?? []).map((row) => row.input.key),
      ...(snoozedRows() ?? []).map((row) => row.input.key),
      ...(settledRows() ?? []).map((row) => row.input.key),
    ]
  })

  const rowRefs = new Map<string, HTMLElement>()

  createSessionRowNavigation({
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

  function SessionRow(input: { rowKey: string; section: "pinned" | "active" | "working" | "snoozed" | "settled" }) {
    const row = () => rowByKey().get(input.rowKey)

    const entry = () => entryByKey().get(input.rowKey)

    const section = () => (row()?.input.archived ? "settled" : input.section)

    const isPinned = () => {
      const value = entry()

      return !!value && pinned(value)
    }

    const status = () => row()?.state.status ?? "ready"

    const isOpen = () => {
      const value = entry()

      return !!value && !!openTab(value)
    }

    const menu = () => {
      const value = entry()

      if (!value) return null

      const archived = !!row()?.state.archived
      const snoozed = !!row()?.state.snoozed
      const presets = snoozePresets(Date.now())

      return (
        <>
          <Menu.Item onSelect={() => (isPinned() ? unpin(value) : pin(value))}>
            {language.t(isPinned() ? "sidebar.recent.unpin" : "sidebar.recent.pin")}
          </Menu.Item>
          <Show
            when={archived}
            fallback={
              <>
                <Menu.Separator />
                <For each={presets}>
                  {(preset) => (
                    <Menu.Item onSelect={() => snooze(value, preset.until)}>
                      <span class="flex min-w-0 flex-1 items-center justify-between gap-3">
                        <span class="truncate">{language.t(preset.labelKey)}</span>
                        <Show when={preset.until < new Date(8.64e15).getTime()}>
                          <span class="shrink-0 text-[11px] text-v2-text-text-faint">
                            {new Date(preset.until).toLocaleTimeString(undefined, {
                              hour: "numeric",
                              minute: "2-digit",
                            })}
                          </span>
                        </Show>
                      </span>
                    </Menu.Item>
                  )}
                </For>
                <Menu.Item onSelect={() => customSnooze(value)}>{language.t("sidebar.t3.snooze.custom")}</Menu.Item>
                <Show when={snoozed}>
                  <Menu.Item onSelect={() => wake(value)}>{language.t("sidebar.t3.wakeNow")}</Menu.Item>
                </Show>
              </>
            }
          >
            <Menu.Item onSelect={() => wake(value)}>{language.t("sidebar.t3.wakeNow")}</Menu.Item>
          </Show>
          <Menu.Item onSelect={() => (archived ? unsettle(value) : settle(value))}>
            {language.t(archived ? "sidebar.t3.unsettle" : "sidebar.t3.settle")}
          </Menu.Item>
          <Menu.Separator />
          <Menu.Item onSelect={() => rename(value)}>{language.t("common.rename")}</Menu.Item>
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
          <Show when={!state.workingShelf() && section() === "active"}>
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
              <For each={snoozePresets(Date.now())}>
                {(preset) => (
                  <Menu.Item onSelect={() => snooze(value, preset.until)}>
                    <span class="flex min-w-0 flex-1 items-center justify-between gap-3">
                      <span class="truncate">{language.t(preset.labelKey)}</span>
                      <span class="shrink-0 text-[11px] text-v2-text-text-faint">
                        {preset.until >= 8.64e15
                          ? ""
                          : new Date(preset.until).toLocaleTimeString(undefined, {
                              hour: "numeric",
                              minute: "2-digit",
                            })}
                      </span>
                    </span>
                  </Menu.Item>
                )}
              </For>
              <Menu.Separator />
              <Menu.Item onSelect={() => customSnooze(value)}>{language.t("sidebar.t3.snooze.custom")}</Menu.Item>
            </Menu.Content>
          </Menu.Portal>
        </Menu>
      )
    }

    const value = () => entry()!
    const current = () => row()!

    return (
      <Show when={entry()}>
        <Menu.Context modal={false}>
          <Menu.Context.Trigger
            as="div"
            role="button"
            tabIndex={0}
            data-t3-row={current().input.key}
            data-section={section()}
            data-status={status()}
            data-woke={current().state.woke ? "" : undefined}
            data-active={routeKey() === current().input.key ? "" : undefined}
            aria-label={rowLabel(value(), status(), isPinned(), language)}
            aria-current={routeKey() === current().input.key ? "page" : undefined}
            class="group/row relative flex h-8 w-full min-w-0 shrink-0 select-none items-center gap-1.5 overflow-hidden rounded-[6px] ps-1.5 pe-1.5 text-start text-[13px] leading-[var(--line-height-compact)] focus-visible:-outline-offset-2"
            classList={{
              "bg-v2-overlay-simple-overlay-hover text-v2-text-text-base": routeKey() === current().input.key,
              "text-v2-text-text-faint hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base":
                routeKey() !== current().input.key,
            }}
            onClick={() => openEntry(value())}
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
            onDblClick={(event) => {
              if (event.target !== event.currentTarget) return
              event.preventDefault()
              rename(value())
            }}
          >
            <span data-slot="t3-project" class="flex size-4 shrink-0 items-center justify-center">
              <Show
                when={value().ctx.projects.forSession(value().session)}
                fallback={<span class="block size-3.5 rounded-[3px] border border-v2-border-border-muted" />}
              >
                {(project) => <ProjectIcon project={project()} />}
              </Show>
            </span>
            <span class="min-w-0 flex-1 truncate" dir="auto">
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
                          <span
                            class={`size-1.5 rounded-full ${STATUS_DOT[status() as keyof typeof STATUS_DOT]}`}
                            aria-hidden
                          />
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
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.stopPropagation()
                      section() === "snoozed" ? wake(value()) : settle(value())
                    }}
                  />
                }
              >
                <IconButton
                  size="small"
                  variant="ghost-muted"
                  icon={<Icon name="circle-check" />}
                  aria-label={language.t("sidebar.t3.unsettle")}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation()
                    unsettle(value())
                  }}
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
                  <Menu.Content onCloseAutoFocus={(event) => event.preventDefault()}>{menu()}</Menu.Content>
                </Menu.Portal>
              </Menu>
            </span>
          </Menu.Context.Trigger>
          <Menu.Context.Portal>
            <Menu.Context.Content onCloseAutoFocus={(event) => event.preventDefault()}>{menu()}</Menu.Context.Content>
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
          <SessionRow rowKey={key()} section={section} />
        </div>
      )}
    </Key>
  )

  function SortableRow(props: { rowKey: string; index: number; section: "pinned" | "active" }) {
    const sortable = useSortable({
      get id() {
        return props.rowKey
      },
      get index() {
        return props.index
      },
    })

    return (
      <div
        ref={(element) => {
          sortable.ref(element)
          rowRefs.set(props.rowKey, element)
          onCleanup(() => rowRefs.get(props.rowKey) === element && rowRefs.delete(props.rowKey))
        }}
      >
        <SessionRow rowKey={props.rowKey} section={props.section} />
      </div>
    )
  }

  const renderSortable = (
    keys: readonly string[],
    section: "pinned" | "active",
    onReorder: (current: readonly string[], next: readonly string[]) => void,
  ) => (
    <DragDropProvider
      sensors={[
        PointerSensor.configure({
          activationConstraints: [new PointerActivationConstraints.Distance({ value: 4 })],
          preventActivation: (event) =>
            event.target instanceof Element &&
            !!event.target.closest('button, a, [contenteditable="true"], [contenteditable="plaintext-only"]'),
        }),
      ]}
      modifiers={[RestrictToVerticalAxis]}
      plugins={(defaults) => [
        ...defaults.filter((plugin) => plugin !== Accessibility),
        Feedback.configure({ dropAnimation: null }),
      ]}
      onDragEnd={(event) => {
        const source = event.operation.source

        if (event.canceled || !isSortable(source) || source.initialIndex === source.index) return

        onReorder(keys, arrayMove([...keys], source.initialIndex, source.index))
      }}
    >
      <div data-t3-sortable={section} data-focus-scope class="flex shrink-0 flex-col gap-px">
        <Key each={keys} by={(key) => key}>
          {(key, index) => <SortableRow rowKey={key()} index={index()} section={section} />}
        </Key>
      </div>
    </DragDropProvider>
  )

  return (
    <div class="flex min-h-0 flex-1 flex-col" data-component="t3-sidebar">
      <div class="flex shrink-0 flex-col gap-1.5 pb-1">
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

            if (event.key === "ArrowDown" && searching()) {
              event.preventDefault()
              rowRefs
                .get(searchRowKeys()[0] ?? "")
                ?.querySelector<HTMLElement>("[data-t3-row]")
                ?.focus()

              return
            }

            if (event.key === "Enter" && searching()) {
              const entry = searchEntries()[0]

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
          <Show when={(sections().pinned?.length ?? 0) > 0}>
            <div role="group" aria-label={language.t("sidebar.t3.section.pinned")}>
              {renderSortable(pinnedKeys(), "pinned", movePinnedTo)}
            </div>
          </Show>

          <div role="group" aria-label={language.t("sidebar.t3.section.active")}>
            <Show when={!state.workingShelf()} fallback={renderKeys(activeKeys(), "active")}>
              {renderSortable(activeKeys(), "active", moveActiveTo)}
            </Show>
          </div>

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

          <Show when={(sections().working?.length ?? 0) > 0}>
            <ShelfHeader
              shelf="working"
              label={language.t("sidebar.t3.section.working")}
              count={sections().working?.length ?? 0}
              expanded={shelfExpanded("working")}
              working
              push
              onToggle={() => state.toggleShelf("working")}
            />
            {renderKeys(workingVisibleKeys(), "working")}
          </Show>

          <Show when={(sections().snoozed?.length ?? 0) > 0}>
            <ShelfHeader
              shelf="snoozed"
              label={language.t("sidebar.t3.section.snoozed")}
              count={sections().snoozed?.length ?? 0}
              expanded={shelfExpanded("snoozed")}
              push={sections().working.length === 0}
              onToggle={() => state.toggleShelf("snoozed")}
            />
            {renderKeys(snoozedVisibleKeys(), "snoozed")}
          </Show>

          <div class="shrink-0">
            <ShelfHeader
              shelf="settled"
              label={language.t("sidebar.t3.section.settled")}
              count={sections().settled?.length ?? 0}
              more={source.archivedMore()}
              expanded={shelfExpanded("settled")}
              push={sections().working.length === 0 && sections().snoozed.length === 0}
              onToggle={() => state.toggleShelf("settled")}
            />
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

        <Show when={!searching() && source.failed()}>
          <div class="flex justify-center p-2">
            <Button variant="ghost-muted" size="small" onClick={source.retry}>
              {language.t("common.retry")}
            </Button>
          </div>
        </Show>
      </div>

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
  /** Pushes the first visible shelf to the bottom, as T3 does. */
  push?: boolean
  onToggle: () => void
}) {
  return (
    <div
      class="group/shelf flex h-7 shrink-0 items-center rounded-[6px] pe-1"
      classList={{ "mt-2": !props.push, "mt-auto": props.push }}
      data-shelf={props.shelf}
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
        <span class="shrink-0 font-normal tabular-nums text-v2-text-text-faint">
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
