import { createEffect, createMemo, createResource, createSignal, onCleanup, onMount, Show, type JSX } from "solid-js"
import path from "path"
import type { SessionInfo } from "@opencode/client"
import { Project } from "@opencode/schema/project"
import { TextAttributes, type RGBA } from "@opentui/core"
import { DIALOG_LIST_INSET, useDialog } from "../ui/dialog"
import { DialogSelect, type DialogSelectOption, type DialogSelectRef } from "../ui/dialog-select"
import { useRoute } from "../context/route"
import { useData } from "../context/data"
import { Keymap } from "../context/keymap"
import { Locale } from "../util/locale"
import { useTheme } from "../context/theme"
import { useClient } from "../context/client"
import { useLocal } from "../context/local"
import { createDebouncedSignal } from "../util/signal"
import { useToast } from "../ui/toast"
import { DialogSessionCopy } from "./dialog-session-copy"
import { DialogSessionRename } from "./dialog-session-rename"
import { DialogSessionSnooze } from "./dialog-session-snooze"
import { Spinner } from "./spinner"
import { errorMessage } from "../util/error"
import { useSessionTabs } from "../context/session-tabs"
import { useStorage } from "../context/storage"
import { useConfig, useNewDesigns } from "../config"
import { withTimestampedFallback } from "@opencode/util/session-title-fallback"
import { projectName } from "../util/project"
import { useLocation } from "../context/location"
import {
  SESSION_WORKING_EXIT_GRACE_MS,
  moveActiveSessionOrder,
  partitionSessionSidebar,
  relativeTime,
  hasUnseenFailure,
  sessionSidebarState,
  shelfForSection,
  snoozeWakeLabel,
  visibleSectionRows,
  type SessionSidebarActivity,
  type SessionSidebarInput,
  type SessionSidebarMeta,
  type SessionSidebarRow,
  type SessionSidebarSections,
  type SessionSidebarStatus,
} from "../session-sidebar"

export function DialogSessionList(props: { workingExitGraceMs?: number } = {}) {
  const dialog = useDialog()
  const route = useRoute()
  const data = useData()
  const theme = useTheme().surface("dialog")
  const client = useClient()
  const local = useLocal()
  const sessionTabs = useSessionTabs()
  const config = useConfig().data
  const newDesigns = useNewDesigns()
  const toast = useToast()
  const activeLocation = useLocation()
  const [filter, setFilter] = createSignal("")
  const [search, setSearch] = createDebouncedSignal("", 150)
  const [toDelete, setToDelete] = createSignal<string>()
  const [now, setNow] = createSignal(Date.now())
  const [settledLimit, setSettledLimit] = createSignal(100)
  const [searchLimit, setSearchLimit] = createSignal(50)
  const shortcuts = Keymap.useShortcuts()
  const [prefs, updatePrefs] = useStorage().store("session-list", {
    initial: { allProjects: config.tabs?.scope !== "cwd" },
  })
  const allProjects = () => prefs.allProjects
  const pickerLocation = () =>
    (route.data.type === "session" ? data.session.get(route.data.sessionID)?.location : undefined) ??
    activeLocation.ref ??
    data.location.default()

  function scopedQuery(current: NonNullable<ReturnType<typeof data.location.info>>) {
    if (allProjects()) return {}
    if (current.project.id === Project.ID.global) return { directory: current.directory }
    return {
      project: current.project.id,
      subpath: path.relative(current.project.directory, current.directory).replaceAll("\\", "/"),
    }
  }

  async function listOpenSessions(current: NonNullable<ReturnType<typeof data.location.info>>) {
    const scope = scopedQuery(current)
    const sessions: SessionInfo[] = []
    const seen = new Set<string>()
    let cursor: string | undefined
    // T3 keeps every active thread and pages only settled history. Loading all
    // open pages makes old pins, snoozes and working sessions reachable instead
    // of making the user walk one combined cursor past Settled.
    while (true) {
      const response = await client.api.session.list({
        ...scope,
        archived: false,
        limit: 100,
        order: "desc",
        parentID: null,
        ...(cursor ? { cursor } : {}),
      })
      sessions.push(...response.data)
      const next = response.cursor.next
      if (response.data.length === 0 || !next || seen.has(next)) break
      seen.add(next)
      cursor = next
    }
    return sessions
  }

  const [browseResults, { refetch: refetchBrowse }] = createResource(
    () => ({ allProjects: allProjects(), location: pickerLocation() }),
    async ({ allProjects, location }) => {
      try {
        if (!data.location.info(location)) await data.location.sync(location)
        const current = data.location.info(location)
        if (!current) throw new Error("Location unavailable")
        const scope = scopedQuery(current)
        const [open, settled] = await Promise.all([
          listOpenSessions(current),
          client.api.session.list({
            ...scope,
            archived: true,
            limit: settledLimit(),
            order: "desc",
            parentID: null,
          }),
        ])
        return {
          allProjects,
          location,
          open,
          settled: settled.data,
          error: undefined,
        }
      } catch (error) {
        // A transient transport failure must degrade search, not crash the TUI
        // through the root ErrorBoundary when the errored resource is read.
        return {
          allProjects,
          location,
          open: [] as SessionInfo[],
          settled: [] as SessionInfo[],
          error,
        }
      }
    },
  )

  const [searchResults, { refetch: refetchSearch }] = createResource(
    () => ({
      query: search().trim(),
      allProjects: allProjects(),
      location: pickerLocation(),
    }),
    async ({ query, allProjects, location }) => {
      if (!query) return undefined
      try {
        if (!data.location.info(location)) await data.location.sync(location)
        const current = data.location.info(location)
        if (!current) throw new Error("Location unavailable")
        const response = await client.api.session.list({
          ...scopedQuery(current),
          search: query,
          limit: searchLimit(),
          order: "desc",
          parentID: null,
        })
        return {
          query,
          allProjects,
          location,
          sessions: response.data,
          hasMore: response.data.length >= searchLimit(),
          error: undefined,
        }
      } catch (error) {
        return { query, allProjects, location, sessions: [] as SessionInfo[], hasMore: false, error }
      }
    },
  )

  // Snoozes wake, relative labels age and the Working exit grace expires on a
  // shared clock. The grace deadline gets its own timer so the shelf changes
  // promptly without repainting the dialog every second.
  const timer = setInterval(() => setNow(Date.now()), 30_000)
  onCleanup(() => clearInterval(timer))

  const currentSessionID = createMemo(() =>
    route.data.type === "session" && route.data.sessionID !== "dummy"
      ? data.session.root(route.data.sessionID)
      : undefined,
  )
  const localSessions = createMemo(() => {
    const current = data.location.info(pickerLocation())
    return data.session
      .list()
      .filter(
        (session) =>
          allProjects() ||
          (session.projectID === current?.project.id && session.location.directory === current.directory),
      )
      .filter((session) => !session.parentID)
  })
  const allSessions = createMemo(() => {
    const synced = new Map(localSessions().map((session) => [session.id, session]))
    const byID = new Map<string, SessionInfo>()
    for (const session of localSessions()) byID.set(session.id, session)
    const browse = browseResults()
    if (
      browse &&
      browse.allProjects === allProjects() &&
      browse.location.directory === pickerLocation().directory &&
      !browse.error
    ) {
      for (const session of [...browse.open, ...browse.settled]) byID.set(session.id, synced.get(session.id) ?? session)
    }
    const query = filter().trim()
    if (query && query === search().trim() && !searchResults.loading) {
      const result = searchResults()
      if (
        result?.query === query &&
        result.allProjects === allProjects() &&
        !result.error &&
        result.location.directory === pickerLocation().directory
      )
        for (const session of result.sessions) byID.set(session.id, synced.get(session.id) ?? session)
    }
    // Keep the route and the sessions the sidebar tracks visible even when a
    // page or the local sync window does not include them.
    for (const id of [currentSessionID(), ...local.session.pinned(), ...local.session.tracked()]) {
      if (!id || byID.has(id)) continue
      const session = synced.get(id)
      if (session) byID.set(id, session)
    }
    return [...byID.values()]
  })
  const sessions = createMemo(() => {
    const query = filter().trim()
    return allSessions().filter(
      (session) => !query || withTimestampedFallback(session).toLowerCase().includes(query.toLowerCase()),
    )
  })

  const activity = (session: SessionSidebarInput): SessionSidebarActivity => {
    const root = data.session.root(session.id)
    const members = [...new Set([root, session.id, ...data.session.family(root)])]
    return {
      status: members.some((id) => data.session.status(id) === "running") ? "running" : "idle",
      approvals: members.reduce((total, id) => total + (data.session.permission.list(id)?.length ?? 0), 0),
      questions: members.flatMap((id) => (data.session.form.list(id) ?? []).map((item) => item.id)),
    }
  }

  // The server's run outcome and viewed watermark survive TUI restarts, so a
  // completion or failure that happened while closed still reads as unseen.
  // Local event timestamps remain for servers and runs without that detail.
  function sessionMeta(session: SessionSidebarInput, running = false): SessionSidebarMeta {
    const meta = local.session.meta(session.id)
    const idle = session.time.idle
    let completedAt = meta.completedAt
    let failedAt = meta.failedAt
    // A live execution event can be newer than the list snapshot that carries
    // the server's run outcome, so the newer edge wins until the next sync.
    if (session.outcome !== undefined && (idle ?? 0) >= Math.max(meta.completedAt ?? 0, meta.failedAt ?? 0)) {
      completedAt = session.outcome === "succeeded" ? (idle ?? meta.completedAt) : undefined
      failedAt = session.outcome === "failed" ? (idle ?? meta.failedAt) : undefined
    }
    // A retry already running supersedes the previous run's failure, however it
    // was started. Without this, a remote/scheduled retry keeps the stale
    // Failed marker until the next run finishes and syncs its outcome.
    if (running) failedAt = undefined
    return {
      ...meta,
      completedAt,
      failedAt,
      visitedAt: local.session.isForcedUnread(session.id)
        ? meta.visitedAt
        : Math.max(meta.visitedAt ?? 0, session.time.viewed ?? 0) || undefined,
    }
  }

  const settledHasMore = createMemo(() => {
    const result = browseResults()
    return Boolean(
      result &&
        result.allProjects === allProjects() &&
        result.location.directory === pickerLocation().directory &&
        !result.error &&
        result.settled.length >= settledLimit(),
    )
  })
  const searchHasMore = createMemo(() => {
    const query = filter().trim()
    const result = searchResults()
    return Boolean(
      query &&
        query === search().trim() &&
        !searchResults.loading &&
        result?.query === query &&
        result.allProjects === allProjects() &&
        result.location.directory === pickerLocation().directory &&
        !result.error &&
        result.hasMore,
    )
  })

  const pinnedSet = createMemo(() => new Set(local.session.pinned()))
  const workingObservation = createMemo(() => {
    const at = now()
    const pinned = pinnedSet()
    const observations = allSessions().flatMap((session) => {
      const value = activity(session)
      const meta = sessionMeta(session, value.status === "running")
      const state = sessionSidebarState({ session, meta, activity: value, now: at })
      return [
        {
          id: session.id,
          working: state.status === "working",
          actionable:
            (value.approvals ?? 0) > 0 ||
            (value.questions?.length ?? 0) > 0 ||
            hasUnseenFailure(meta) ||
            session.outcome === "failed",
          excluded: state.archived || state.snoozed || pinned.has(session.id),
        },
      ]
    })
    return local.session.observeWorking({
      observations,
      now: at,
      graceMs: props.workingExitGraceMs ?? SESSION_WORKING_EXIT_GRACE_MS,
    })
  })
  createEffect(() => {
    const deadline = workingObservation().nextDeadline
    if (deadline === undefined) return
    const handle = setTimeout(() => setNow(Date.now()), Math.max(0, deadline - Date.now()) + 10)
    onCleanup(() => clearTimeout(handle))
  })
  // A snooze wake gets the same precise deadline treatment as the Working
  // grace, so the row leaves the shelf on time instead of on the next minute
  // or half-minute tick.
  createEffect(() => {
    const at = now()
    const next = allSessions()
      .flatMap((session) => {
        const until = sessionMeta(session).snoozedUntil
        return until !== undefined && until > at ? [until] : []
      })
      .reduce<number | undefined>(
        (earliest, until) => (earliest === undefined || until < earliest ? until : earliest),
        undefined,
      )
    if (next === undefined) return
    const handle = setTimeout(() => setNow(Date.now()), Math.max(0, next - Date.now()) + 10)
    onCleanup(() => clearTimeout(handle))
  })

  const sections = createMemo(() =>
    partitionSessionSidebar({
      sessions: sessions(),
      meta: (session) => sessionMeta(session, activity(session).status === "running"),
      activity: (session) => activity(session),
      pinned: local.session.pinned(),
      now: now(),
      workingShelf: local.session.workingShelf(),
      working: (session) => workingObservation().states.get(session.id)?.working ?? false,
      returnedAt: (session) => workingObservation().states.get(session.id)?.returnedAt,
    }),
  )

  const listLoading = createMemo(() => (filter().trim() ? searchResults.loading : browseResults.loading))

  const searchState = createMemo(() => {
    const query = filter().trim()
    if (query !== search().trim() || searchResults.loading)
      return { message: query ? "Searching sessions…" : "Loading sessions…", error: false }
    if (!query && browseResults()?.error)
      return { message: "Could not load sessions. Reopen the list to try again.", error: true }
    const result = searchResults()
    if (result?.query === query && result.error)
      return {
        message: query ? "Could not search sessions. Change the search to try again." : "Could not load sessions.",
        error: true,
      }
    return { message: query ? "No sessions found" : "No sessions available", error: false }
  })

  const quickSwitchHint = createMemo(() => {
    if (sessionTabs.enabled()) return
    const first = shortcuts.get("session.quick_switch.1")
    const last = shortcuts.get("session.quick_switch.9")
    if (!first || !last) return
    return quickSwitchRange(first, last)
  })
  const quickSwitchFooterHints = createMemo(() => {
    const hint = quickSwitchHint()
    return hint && local.session.slots().length > 0 ? [{ title: "switch", label: hint }] : []
  })
  const currentProjectName = createMemo(() => {
    const current = data.location.info(pickerLocation())
    if (!current) return ""
    const project = data.project.get(current.project.id)
    return projectName(project) ?? ""
  })

  const slotByID = createMemo(() => new Map(local.session.slots().map((sessionID, index) => [sessionID, index + 1])))

  function buildOption(row: SessionSidebarRow): DialogSelectOption<string> {
    const session = row.session as SessionInfo
    const state = row.state
    const directory = session.location.directory
    const project = data.project.get(session.projectID)
    const root = session.subpath ? path.resolve(directory, ...session.subpath.split("/").map(() => "..")) : directory
    const relative = project ? path.relative(project.canonical ?? root, root) : ""
    const location =
      relative.startsWith("..") || path.isAbsolute(relative) ? undefined : Locale.truncate(path.basename(root), 25)
    const slot = sessionTabs.enabled() ? undefined : slotByID().get(session.id)
    const deleting = toDelete() === session.id
    const footer = state.snoozed
      ? `snoozed ${snoozeWakeLabel(state.snoozedUntil!, now())}`
      : state.archived
        ? `settled ${relativeTime(session.time.archived ?? session.time.updated, now())}`
        : state.status === "working"
          ? "working"
          : [relativeTime(session.time.updated, now()), location].filter(Boolean).join(" · ")
    return {
      title: deleting ? `Press ${shortcuts.get("session.delete")} again to confirm` : withTimestampedFallback(session),
      titleView: deleting ? undefined : (
        <>
          {local.session.isPinned(session.id) ? <span style={{ fg: theme.hue.accent[200] }}>* </span> : null}
          {withTimestampedFallback(session)}
        </>
      ),
      value: session.id,
      footer,
      bg: deleting ? theme.background.action.destructive.focused : undefined,
      fg: deleting ? theme.text.action.destructive.focused : undefined,
      gutter: sidebarGutter(theme, state.status, slot),
    }
  }

  // T3 keeps a shelf header visible when collapsed, with the route session as
  // its only row. DialogSelect hides empty groups, so a collapsed shelf gets
  // one expand row that carries the same label and count.
  const options = createMemo(() => {
    const current = currentSessionID()
    const rows: DialogSelectOption<string>[] = []

    function add(name: string, list: SessionSidebarRow[], shelf?: "working" | "snoozed" | "settled", hasMore = false) {
      // Do not seed the initial selection with an empty shelf placeholder while
      // the list is still loading: when sessions arrive above it, DialogSelect
      // keeps the anchor and the cursor would open on the shelf instead.
      if (sessions().length === 0 && list.length === 0 && listLoading()) return
      const expanded = shelf ? local.session.shelves()[shelf] : true
      const visible = shelf ? visibleSectionRows({ rows: list, expanded, routeSessionID: current }) : list
      const label = shelf
        ? `${expanded ? "▾" : "▸"} ${name} · ${list.length}${hasMore ? "+" : ""}`
        : `${name} · ${list.length}`
      if (list.length === 0 && shelf !== "settled") return
      if (shelf && !expanded && visible.length === 0) {
        rows.push({
          title: list.length === 0 ? `No ${name.toLowerCase()} sessions` : `Show ${list.length} ${name.toLowerCase()}`,
          value: `shelf:${shelf}`,
          footer: "enter to expand",
          category: label,
        })
        return
      }
      if (list.length === 0) {
        rows.push({
          title: "No settled sessions",
          value: `shelf:${shelf}`,
          footer: "enter to expand",
          category: label,
        })
        return
      }
      for (const row of visible) {
        const option = buildOption(row)
        option.category = label
        rows.push(option)
      }
      if (hasMore && expanded)
        rows.push({
          title: `Show more ${name.toLowerCase()} sessions`,
          value: `more:${shelf ?? "search"}`,
          footer: "enter to load",
          category: label,
        })
    }

    add("Pinned", sections().pinned)
    add("Active", sections().active)
    if (local.session.workingShelf()) add("Working", sections().working, "working")
    add("Snoozed", sections().snoozed, "snoozed")
    add("Settled", sections().settled, "settled", !filter().trim() && settledHasMore())
    if (filter().trim() && searchHasMore())
      rows.push({
        title: "Show more search results",
        value: "more:search",
        footer: "enter to load",
        category: "Search results",
      })
    return rows
  })

  const [selectedID, setSelectedID] = createSignal<string>()
  const [selectRef, setSelectRef] = createSignal<DialogSelectRef<string>>()

  // The dialog does not call onMove for programmatic selection (initial row,
  // clamped index after options arrive). Read the selection ref so the action
  // bar follows every highlighted row, not only keyboard moves.
  createEffect(() => {
    const value = selectRef()?.selected?.value
    if (typeof value === "string") setSelectedID(value)
  })

  function isShelf(value: unknown): value is string {
    return typeof value === "string" && value.startsWith("shelf:")
  }

  function shelfOf(value: unknown): "working" | "snoozed" | "settled" | undefined {
    if (!isShelf(value)) return undefined
    const shelf = value.slice("shelf:".length)
    if (shelf === "working" || shelf === "snoozed" || shelf === "settled") return shelf
    return undefined
  }

  function moreOf(value: unknown): "settled" | "search" | undefined {
    if (typeof value !== "string" || !value.startsWith("more:")) return undefined
    const more = value.slice("more:".length)
    if (more === "settled" || more === "search") return more
    return undefined
  }

  function isActionRow(value: unknown) {
    return isShelf(value) || moreOf(value) !== undefined
  }

  let undoAction: { run: () => void | Promise<void>; expires: number } | undefined
  function offerUndo(message: string, run: () => void | Promise<void>) {
    const action = { run, expires: Date.now() + 5000 }
    undoAction = action
    toast.show({
      variant: "info",
      message,
      action: {
        label: "undo",
        run: () => {
          if (undoAction !== action || Date.now() > action.expires) return
          undoAction = undefined
          void run()
        },
      },
    })
  }
  function undoLast() {
    if (!undoAction || Date.now() > undoAction.expires) return
    const action = undoAction.run
    undoAction = undefined
    toast.dismiss()
    void action()
  }

  function loadMore(value: string | undefined) {
    const more = moreOf(value)
    if (more === "settled") {
      setSettledLimit((limit) => limit + 100)
      void refetchBrowse()
      return
    }
    if (more === "search") {
      setSearchLimit((limit) => limit + 50)
      void refetchSearch()
    }
  }

  function loadMoreSessions() {
    if (filter().trim()) {
      if (searchHasMore()) loadMore("more:search")
      return
    }
    if (settledHasMore()) loadMore("more:settled")
  }

  function copySelected() {
    const id = selectedID()
    if (!id || isActionRow(id)) return
    const target = sessions().find((item) => item.id === id)
    if (!target) return
    dialog.replace(() => (
      <DialogSessionCopy
        sessionID={target.id}
        directory={target.location.directory}
        onDone={() => dialog.replace(() => <DialogSessionList workingExitGraceMs={props.workingExitGraceMs} />)}
      />
    ))
  }

  function togglePin(sessionID: string) {
    const snapshot = local.session.snapshot(sessionID)
    local.session.togglePin(sessionID)
    offerUndo(local.session.isPinned(sessionID) ? "Pinned session" : "Unpinned session", () =>
      local.session.restore(sessionID, snapshot),
    )
  }

  function sectionOf(sessionID: string | undefined): keyof SessionSidebarSections | undefined {
    if (!sessionID) return undefined
    const keys = ["pinned", "active", "working", "snoozed", "settled"] as const
    return keys.find((key) => sections()[key].some((row) => row.session.id === sessionID))
  }

  function toggleShelf(value: string | undefined) {
    // A collapsed shelf is represented by a placeholder row, so it toggles directly.
    const placeholder = shelfOf(value)
    if (placeholder) {
      local.session.toggleShelf(placeholder)
      return
    }
    const section = sectionOf(value)
    if (!section) return
    const shelf = shelfForSection(section)
    if (shelf) local.session.toggleShelf(shelf)
  }

  async function refreshLists() {
    await refetchBrowse()
    if (search()) await refetchSearch()
  }

  async function setArchived(sessionID: string, archived: boolean, announce = true) {
    const snapshot = local.session.snapshot(sessionID)
    try {
      await client.api.session.update({ sessionID, archived })
    } catch (error) {
      toast.show({
        variant: "error",
        title: archived ? "Failed to settle session" : "Failed to unsettle session",
        message: errorMessage(error),
      })
      return
    }
    if (archived) local.session.settle(sessionID)
    else local.session.unsettle(sessionID)
    await refreshLists()
    if (!announce || !archived) return
    offerUndo("Settled session", async () => {
      await setArchived(sessionID, false, false)
      local.session.restore(sessionID, snapshot)
    })
  }

  onMount(() => dialog.setSize("large"))

  async function remove(sessionID: string) {
    try {
      await client.api.session.remove({ sessionID })
    } catch (error) {
      toast.show({
        variant: "error",
        title: "Failed to delete session",
        message: errorMessage(error),
      })
      setToDelete(undefined)
      return
    }
    setToDelete(undefined)
    await refreshLists()
  }

  function requestDelete() {
    const id = selectedID()
    if (!id || isActionRow(id)) return
    if (toDelete() === id) {
      void remove(id)
      return
    }
    setToDelete(id)
  }

  function renameSelected() {
    const id = selectedID()
    if (!id || isActionRow(id)) return
    const session = sessions().find((item) => item.id === id)
    DialogSessionRename.show(dialog, id, session && withTimestampedFallback(session))
  }

  function moveSelection(direction: -1 | 1) {
    const id = selectedID()
    if (!id || isActionRow(id)) return
    if (local.session.isPinned(id)) {
      local.session.movePin(id, direction)
      return
    }
    // T3 pauses manual Active ordering while the Working section is on, when
    // Active follows the most recent return instead.
    if (local.session.workingShelf() || sectionOf(id) !== "active") return
    const move = moveActiveSessionOrder(sections().active, id, direction)
    if (move) local.session.setActiveOrderKey(move.sessionID, move.orderKey)
  }

  // T3's context menu is stateful; the terminal action bar shows only the
  // actions that apply to the selected row so the footer stays readable.
  const actions = createMemo(() => {
    const id = selectedID()
    if (!id || isActionRow(id)) return []
    const section = sectionOf(id)
    if (!section) return []
    const session = sessions().find((item) => item.id === id)
    const working = session ? activity(session).status === "running" : false
    const meta = session ? sessionMeta(session, working) : local.session.meta(id)
    const snoozed = section === "snoozed"
    const settled = section === "settled"
    return [
      {
        command: "session.pin.toggle",
        title: "pin/unpin",
        hidden: sessionTabs.enabled(),
        onTrigger: (option: { value: string }) => {
          if (!isShelf(option.value)) togglePin(option.value)
        },
      },
      ...(snoozed
        ? [
            {
              command: "session.wake",
              title: "wake",
              onTrigger: (option: { value: string }) => {
                if (isShelf(option.value)) return
                const snapshot = local.session.snapshot(option.value)
                local.session.wake(option.value)
                offerUndo("Woke session", () => local.session.restore(option.value, snapshot))
              },
            },
          ]
        : settled
          ? []
          : [
              {
                command: "session.snooze",
                title: "snooze",
                disabled: (syncPermissionCount(id) ?? 0) > 0,
                onTrigger: (option: { value: string }) => {
                  if (isShelf(option.value)) return
                  dialog.replace(() => (
                    <DialogSessionSnooze
                      sessionID={option.value}
                      onDone={() =>
                        dialog.replace(() => <DialogSessionList workingExitGraceMs={props.workingExitGraceMs} />)
                      }
                    />
                  ))
                },
              },
            ]),
      ...(settled
        ? [
            {
              command: "session.unsettle",
              title: "unsettle",
              onTrigger: (option: { value: string }) => {
                if (!isShelf(option.value)) void setArchived(option.value, false)
              },
            },
          ]
        : [
            {
              command: "session.settle",
              title: "settle",
              disabled: working,
              onTrigger: (option: { value: string }) => {
                if (!isShelf(option.value)) void setArchived(option.value, true)
              },
            },
          ]),
      ...(meta.completedAt !== undefined && !working
        ? [
            {
              command: "session.mark_unread",
              title: "unread",
              onTrigger: (option: { value: string }) => {
                if (!isShelf(option.value)) local.session.markUnread(option.value, meta.completedAt!)
              },
            },
          ]
        : []),
      {
        command: "session.delete",
        title: "delete",
        onTrigger: (option: { value: string }) => {
          if (isShelf(option.value)) return
          if (toDelete() !== option.value) {
            setToDelete(option.value)
            return
          }
          void remove(option.value)
        },
      },
      {
        command: "session.rename",
        title: "rename",
        onTrigger: (option: { value: string }) => {
          if (isShelf(option.value)) return
          const target = sessions().find((item) => item.id === option.value)
          DialogSessionRename.show(dialog, option.value, target && withTimestampedFallback(target))
        },
      },
      {
        command: "session.regenerate_title",
        title: "regenerate",
        onTrigger: (option: { value: string }) => {
          if (isShelf(option.value)) return
          void data.session.title.generate(option.value).catch((error) => toast.error(error))
        },
      },
    ]
  })

  function syncPermissionCount(sessionID: string) {
    const root = data.session.root(sessionID)
    return [...new Set([root, sessionID, ...data.session.family(root)])].reduce(
      (total, id) => total + (data.session.permission.list(id)?.length ?? 0),
      0,
    )
  }

  return (
    <DialogSelect
      title="Sessions"
      titleView={
        <box flexDirection="row">
          <text fg={theme.text.base} attributes={TextAttributes.BOLD}>
            Sessions
          </text>
          <Show when={!allProjects() && currentProjectName()}>
            <text fg={theme.text.muted}> for {currentProjectName()}</text>
          </Show>
        </box>
      }
      searchInTitle
      titlePlaceholder={
        !allProjects() && currentProjectName() ? `Search sessions in ${currentProjectName()}` : "Search sessions"
      }
      ref={(value) => setSelectRef(value)}
      options={options()}
      skipFilter={true}
      current={currentSessionID()}
      focusCurrent={false}
      preserveSelection
      onFilter={(query) => {
        setFilter(query)
        setSearch(query)
      }}
      bindings={[
        {
          bind: "ctrl+a",
          title: allProjects() ? "Show current directory sessions" : "Show all project sessions",
          group: "Dialog",
          run: () => {
            void updatePrefs((draft) => {
              draft.allProjects = !allProjects()
            }).catch(() => {})
          },
        },
        {
          bind: "alt+up",
          title: "Move session up",
          group: "Session",
          run: () => moveSelection(-1),
        },
        {
          bind: "alt+down",
          title: "Move session down",
          group: "Session",
          run: () => moveSelection(1),
        },
        {
          bind: "ctrl+shift+g",
          title: "Toggle sidebar shelf",
          group: "Session",
          run: () => toggleShelf(selectedID()),
        },
        {
          bind: "ctrl+shift+w",
          title: "Toggle Working section",
          group: "Session",
          run: () => local.session.toggleWorkingShelf(),
        },
        {
          id: "session.copy_reference",
          title: "Copy session path or ID",
          group: "Session",
          run: copySelected,
        },
        {
          bind: "ctrl+shift+m",
          title: "Load more sessions",
          group: "Session",
          run: loadMoreSessions,
        },
        {
          bind: "ctrl+z",
          title: "Undo sidebar action",
          group: "Session",
          run: undoLast,
        },
        {
          bind: "ctrl+r",
          title: "Rename session",
          group: "Session",
          run: renameSelected,
        },
        {
          bind: "ctrl+d",
          title: "Delete session",
          group: "Session",
          run: requestDelete,
        },
      ]}
      actions={actions()}
      emptyView={
        <box paddingLeft={DIALOG_LIST_INSET} paddingRight={DIALOG_LIST_INSET}>
          <text fg={searchState().error ? theme.text.feedback.error.base : theme.text.muted}>
            {searchState().message}
          </text>
        </box>
      }
      noMatchView={
        <box paddingLeft={DIALOG_LIST_INSET} paddingRight={DIALOG_LIST_INSET}>
          <text fg={searchState().error ? theme.text.feedback.error.base : theme.text.muted}>
            {searchState().message}
          </text>
        </box>
      }
      onMove={(option) => {
        setToDelete(undefined)
        setSelectedID(option.value)
      }}
      onSelect={(option) => {
        const shelf = shelfOf(option.value)
        if (shelf) {
          local.session.toggleShelf(shelf)
          return
        }
        if (moreOf(option.value)) {
          loadMore(option.value)
          return
        }
        route.navigate({ type: "session", sessionID: option.value })
        dialog.clear()
      }}
      footerHints={[
        ...(newDesigns() ? [] : quickSwitchFooterHints()),
        ...(local.session.workingShelf()
          ? []
          : [{ title: "working off", label: "ctrl+shift+w", side: "right" as const }]),
        { title: allProjects() ? "current directory" : "all projects", label: "ctrl+a", side: "right" },
      ]}
    />
  )
}

function quickSwitchRange(first: string, last: string) {
  const prefix = first.slice(0, -1)
  if (first.endsWith("1") && last === `${prefix}9`) return `${prefix}1-9`
  return `${first} through ${last}`
}

function sidebarGutter(
  theme: ReturnType<ReturnType<typeof useTheme>["surface"]>,
  status: SessionSidebarStatus,
  slot?: number,
) {
  if (status === "approval")
    return (color: RGBA) => (
      <text
        fg={color === theme.text.action.primary.focused ? color : theme.text.feedback.warning.base}
        attributes={TextAttributes.BOLD}
      >
        !
      </text>
    )
  if (status === "input")
    return (color: RGBA) => (
      <text
        fg={color === theme.text.action.primary.focused ? color : theme.text.feedback.warning.base}
        attributes={TextAttributes.BOLD}
      >
        ?
      </text>
    )
  if (status === "working") return (color: RGBA) => <Spinner color={color} />
  if (status === "failed") return () => <text fg={theme.text.feedback.error.base}>x</text>
  if (status === "done") return () => <text fg={theme.text.feedback.success.base}>●</text>
  if (status === "woke") return () => <text fg={theme.text.feedback.warning.base}>~</text>
  if (slot !== undefined) return () => <text fg={theme.hue.accent[200]}>{slot}</text>
  return undefined
}

export function sessionStatusGutter(
  theme: ReturnType<ReturnType<typeof useTheme>["surface"]>,
  attention: "permission" | "question" | false,
  running: boolean,
  fallback?: () => JSX.Element,
) {
  if (attention) {
    return (color: RGBA) => (
      <text
        fg={color === theme.text.action.primary.focused ? color : theme.text.feedback.warning.base}
        attributes={TextAttributes.BOLD}
      >
        {attention === "permission" ? "!" : "?"}
      </text>
    )
  }
  if (running) return (color: RGBA) => <Spinner color={color} />
  return fallback
}
