import { createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import path from "path"
import { useDialog } from "../ui/dialog"
import { DialogSelect } from "../ui/dialog-select"
import { useRoute } from "../context/route"
import { useSync } from "../context/sync"
import { createResource } from "solid-js"
import { Locale } from "../util/locale"
import { useProject } from "../context/project"
import { useTheme } from "../context/theme"
import { useSDK } from "../context/sdk"
import { useLocal } from "../context/local"
import { DialogSessionRename } from "./dialog-session-rename"
import { createDebouncedSignal } from "../util/signal"
import { useToast } from "../ui/toast"
import { openWorkspaceSelect, type WorkspaceSelection, warpWorkspaceSession } from "./dialog-workspace-create"
import { Spinner } from "./spinner"
import { errorMessage } from "../util/error"
import { DialogSessionDeleteFailed } from "./dialog-session-delete-failed"
import { useCommandShortcut } from "../keymap"
import { useEvent } from "../context/event"
import { DialogSessionSnooze } from "./dialog-session-snooze"
import {
  partitionSessionSidebar,
  relativeTime,
  shelfForSection,
  snoozeWakeLabel,
  visibleSectionRows,
  type SessionSidebarActivity,
  type SessionSidebarRow,
  type SessionSidebarSections,
} from "../session-sidebar"

type SessionListFilter = { scope?: "project"; path?: string }

export function createDialogSessionListQuery(input: { search?: string; filter: SessionListFilter }) {
  const search = input.search?.trim()
  return {
    roots: true,
    limit: search ? 30 : 100,
    ...(search ? { search } : {}),
    ...input.filter,
  }
}

export function loadDialogSessionList<T>(input: {
  search?: string
  filter: SessionListFilter
  list: (query: ReturnType<typeof createDialogSessionListQuery>) => Promise<{ data?: T[] }>
}) {
  return input.list(createDialogSessionListQuery(input)).then(
    (result) => result.data,
    () => undefined,
  )
}

export function DialogSessionList() {
  const dialog = useDialog()
  const route = useRoute()
  const sync = useSync()
  const project = useProject()
  const { theme } = useTheme()
  const sdk = useSDK()
  const event = useEvent()
  const local = useLocal()
  const toast = useToast()
  const [toDelete, setToDelete] = createSignal<string>()
  const [deleted, setDeleted] = createSignal(new Set<string>())
  const [search, setSearch] = createDebouncedSignal("", 150)
  const [now, setNow] = createSignal(Date.now())
  const deleteHint = useCommandShortcut("session.delete")
  const quickSwitch1 = useCommandShortcut("session.quick_switch.1")
  const quickSwitch9 = useCommandShortcut("session.quick_switch.9")

  const [browseResults, { refetch: refetchBrowse }] = createResource(
    () => sync.session.query(),
    (filter) => loadDialogSessionList({ filter, list: (query) => sdk.client.session.list(query) }),
  )
  const [searchResults, { refetch }] = createResource(
    () => ({ query: search(), filter: sync.session.query() }),
    (input) => {
      if (!input.query) return undefined
      return loadDialogSessionList({
        search: input.query,
        filter: input.filter,
        list: (query) => sdk.client.session.list(query),
      })
    },
  )

  // Snoozes wake and relative labels age on a single clock; a short tick keeps
  // both honest without coupling the sidebar to streaming session updates.
  const timer = setInterval(() => setNow(Date.now()), 30_000)
  onCleanup(() => clearInterval(timer))

  const currentSessionID = createMemo(() => (route.data.type === "session" ? route.data.sessionID : undefined))
  const sessions = createMemo(() => {
    const result = searchResults() ?? browseResults() ?? sync.data.session
    const synced = new Map(sync.data.session.map((session) => [session.id, session]))
    const ids = new Set(result.map((session) => session.id))
    const extra = [currentSessionID(), ...local.session.pinned(), ...local.session.tracked()].flatMap((id) => {
      if (!id || ids.has(id)) return []
      const session = synced.get(id)
      if (session) ids.add(id)
      return session ? [session] : []
    })
    const query = search().trim().toLowerCase()
    return [...result.map((session) => synced.get(session.id) ?? session), ...extra]
      .filter((session) => !deleted().has(session.id))
      .filter((session) => !query || session.title.toLowerCase().includes(query))
  })

  const activity = (sessionID: string): SessionSidebarActivity => ({
    status: sync.data.session_status?.[sessionID]?.type,
    approvals: sync.data.permission[sessionID]?.length ?? 0,
    questions: (sync.data.question[sessionID] ?? []).map((item) => item.id),
  })

  const sections = createMemo(() =>
    partitionSessionSidebar({
      sessions: sessions(),
      meta: (session) => local.session.meta(session.id),
      activity: (session) => activity(session.id),
      pinned: local.session.pinned(),
      now: now(),
    }),
  )

  onCleanup(
    event.on("session.deleted", (event) => {
      setDeleted((current) => new Set(current).add(event.properties.info.id))
    }),
  )

  function recover(session: NonNullable<ReturnType<typeof sessions>[number]>) {
    const workspace = project.workspace.get(session.workspaceID!)
    const list = () => dialog.replace(() => <DialogSessionList />)
    const warp = async (selection: WorkspaceSelection) => {
      const workspaceID = await (async () => {
        if (selection.type === "none") return null
        if (selection.type === "existing") return selection.workspaceID
        let result
        try {
          result = await sdk.client.experimental.workspace.create({ type: selection.workspaceType, branch: null })
        } catch (err) {
          toast.show({
            title: "Failed to create workspace",
            message: errorMessage(err),
            variant: "error",
          })
          return
        }
        const workspace = result?.data
        if (!workspace) {
          toast.show({
            title: "Failed to create workspace",
            message: errorMessage(result?.error ?? "no response"),
            variant: "error",
          })
          return
        }
        await project.workspace.sync()
        return workspace.id
      })()
      if (workspaceID === undefined) return
      await warpWorkspaceSession({
        dialog,
        sdk,
        sync,
        project,
        toast,
        sourceWorkspaceID: session.workspaceID,
        workspaceID,
        sessionID: session.id,
        copyChanges: false,
        done: list,
      })
    }
    dialog.replace(() => (
      <DialogSessionDeleteFailed
        session={session.title}
        workspace={workspace?.name ?? session.workspaceID!}
        onDone={list}
        onDelete={async () => {
          const current = currentSessionID()
          const info = current ? sync.data.session.find((item) => item.id === current) : undefined
          const result = await sdk.client.experimental.workspace.remove({ id: session.workspaceID! })
          if (result.error) {
            toast.show({
              variant: "error",
              title: "Failed to delete workspace",
              message: errorMessage(result.error),
            })
            return false
          }
          await project.workspace.sync()
          await sync.session.refresh()
          await refetchBrowse()
          if (search()) await refetch()
          if (info?.workspaceID === session.workspaceID) {
            route.navigate({ type: "home" })
          }
          return true
        }}
        onRestore={() => {
          void openWorkspaceSelect({
            dialog,
            sdk,
            sync,
            project,
            toast,
            onSelect: (selection) => {
              void warp(selection)
            },
          })
          return false
        }}
      />
    ))
  }

  const quickSwitchHint = createMemo(() => {
    const first = quickSwitch1()
    const last = quickSwitch9()
    if (!first || !last) return undefined
    return quickSwitchRange(first, last)
  })
  const quickSwitchFooterHints = createMemo(() => {
    const hint = quickSwitchHint()
    return hint && local.session.slots().length > 0 ? [{ title: "switch", label: hint }] : []
  })

  const options = createMemo(() => {
    const current = currentSessionID()
    const slotByID = new Map<string, number>(local.session.slots().map((id, i) => [id, i + 1]))
    const rows: Array<ReturnType<typeof buildOption>> = []

    function buildOption(row: SessionSidebarRow) {
      const x = row.session
      const sessionDirectory = x.directory ?? ""
      const directory = x.path
        ? sessionDirectory.endsWith(x.path)
          ? sessionDirectory.slice(0, -x.path.length).replace(/\/$/, "")
          : undefined
        : sessionDirectory
      const location =
        directory && directory !== project.data.project.mainDir ? Locale.truncate(path.basename(directory), 20) : ""
      const isDeleting = toDelete() === x.id
      const slot = slotByID.get(x.id)
      const state = row.state
      const footer = state.snoozed
        ? `snoozed ${snoozeWakeLabel(state.snoozedUntil!, now())}`
        : state.archived
          ? `settled ${relativeTime(x.time.archived ?? x.time.updated, now())}`
          : state.status === "working"
            ? "working"
            : [relativeTime(x.time.updated, now()), location].filter(Boolean).join(" · ")
      const gutter = (() => {
        if (state.status === "working") return () => <Spinner />
        if (slot !== undefined) return () => <text fg={theme.accent}>{slot}</text>
        if (state.status === "approval") return () => <text fg={theme.warning}>!</text>
        if (state.status === "input") return () => <text fg={theme.info}>?</text>
        if (state.status === "failed") return () => <text fg={theme.error}>x</text>
        if (state.status === "done") return () => <text fg={theme.success}>●</text>
        if (state.status === "woke") return () => <text fg={theme.warning}>~</text>
        return undefined
      })()
      return {
        title: isDeleting ? `Press ${deleteHint()} again to confirm` : x.title,
        titleView: isDeleting ? undefined : (
          <>
            {local.session.isPinned(x.id) ? <span style={{ fg: theme.accent }}>* </span> : null}
            {x.title}
          </>
        ),
        bg: isDeleting ? theme.error : undefined,
        value: x.id,
        category: "",
        footer,
        gutter,
      }
    }

    // T3 keeps a shelf header visible when collapsed, with the route thread as
    // its only row. DialogSelect hides empty groups, so a collapsed shelf gets
    // one expand row that carries the same label and count.
    function add(name: string, list: SessionSidebarRow[], shelf?: "working" | "snoozed" | "settled") {
      const expanded = shelf ? local.session.shelves()[shelf] : true
      const visible = shelf ? visibleSectionRows({ rows: list, expanded, routeSessionID: current }) : list
      const label = shelf ? `${expanded ? "▾" : "▸"} ${name} · ${list.length}` : `${name} · ${list.length}`
      if (shelf && !expanded && visible.length === 0) {
        rows.push({
          title: list.length === 0 ? `No ${name.toLowerCase()} sessions` : `Show ${list.length} ${name.toLowerCase()}`,
          titleView: undefined,
          bg: undefined,
          gutter: undefined,
          footer: "enter to expand",
          value: `shelf:${shelf}`,
          category: label,
        })
        return
      }
      if (list.length === 0 && shelf !== "settled") return
      if (list.length === 0) {
        rows.push({
          title: "No settled sessions",
          titleView: undefined,
          bg: undefined,
          gutter: undefined,
          footer: "enter to expand",
          value: `shelf:${shelf}`,
          category: label,
        })
        return
      }
      for (const row of visible) {
        const option = buildOption(row)
        option.category = label
        rows.push(option)
      }
    }

    add("Pinned", sections().pinned)
    add("Active", sections().active)
    add("Working", sections().working, "working")
    add("Snoozed", sections().snoozed, "snoozed")
    add("Settled", sections().settled, "settled")

    return rows
  })

  const [selectedID, setSelectedID] = createSignal<string>()

  createEffect(() => {
    const ids = options().map((option) => option.value)
    const selected = selectedID()
    if (selected && ids.includes(selected)) return
    const current = currentSessionID()
    setSelectedID(current && ids.includes(current) ? current : ids[0])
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

  function sectionOf(sessionID: string | undefined): keyof SessionSidebarSections | undefined {
    if (!sessionID) return undefined
    const keys = ["pinned", "active", "working", "snoozed", "settled"] as const
    return keys.find((key) => sections()[key].some((row) => row.session.id === sessionID))
  }

  function toggleShelf(sessionID: string | undefined) {
    const section = sectionOf(sessionID)
    if (!section) return
    const shelf = shelfForSection(section)
    if (shelf) local.session.toggleShelf(shelf)
  }

  async function setArchived(sessionID: string, archived: boolean) {
    const result = await sdk.client.session.update({
      sessionID,
      time: archived ? { archived: Date.now() } : { unarchive: true },
    })
    if (result.error) {
      toast.show({
        variant: "error",
        title: archived ? "Failed to settle session" : "Failed to unsettle session",
        message: errorMessage(result.error),
      })
      return
    }
    if (archived) local.session.wake(sessionID)
    await sync.session.refresh()
    await refetchBrowse()
    if (search()) await refetch()
  }

  onMount(() => {
    dialog.setSize("large")
  })
  async function remove(sessionID: string) {
    const session = sessions().find((item) => item.id === sessionID)
    const status = session?.workspaceID ? project.workspace.status(session.workspaceID) : undefined
    try {
      const result = await sdk.client.session.delete({ sessionID })
      if (result.error) {
        if (session?.workspaceID) {
          recover(session)
        } else {
          toast.show({
            variant: "error",
            title: "Failed to delete session",
            message: errorMessage(result.error),
          })
        }
        setToDelete(undefined)
        return
      }
    } catch (err) {
      if (session?.workspaceID) {
        recover(session)
      } else {
        toast.show({
          variant: "error",
          title: "Failed to delete session",
          message: errorMessage(err),
        })
      }
      setToDelete(undefined)
      return
    }
    if (status && status !== "connected") {
      await sync.session.refresh()
    }
    await refetchBrowse()
    if (search()) await refetch()
    setToDelete(undefined)
  }

  function requestDelete() {
    const id = selectedID()
    if (!id || isShelf(id)) return
    if (toDelete() === id) {
      void remove(id)
      return
    }
    setToDelete(id)
  }

  function renameSelected() {
    const id = selectedID()
    if (!id || isShelf(id)) return
    dialog.replace(() => <DialogSessionRename session={id} />)
  }

  // T3's context menu is stateful; the terminal action bar shows only the
  // actions that apply to the selected row so the footer stays readable.
  const actions = createMemo(() => {
    const id = selectedID()
    if (!id || isShelf(id)) return []
    const section = sectionOf(id)
    if (!section) return []
    const meta = local.session.meta(id)
    const status = sync.data.session_status?.[id]?.type
    const working = status === "busy" || status === "retry"
    const snoozed = section === "snoozed"
    const settled = section === "settled"
    return [
      {
        command: "session.pin.toggle",
        title: "pin",
        onTrigger: (option: { value: string }) => {
          if (!isShelf(option.value)) local.session.togglePin(option.value)
        },
      },
      ...(snoozed
        ? [
            {
              command: "session.wake",
              title: "wake",
              onTrigger: (option: { value: string }) => {
                if (!isShelf(option.value)) local.session.wake(option.value)
              },
            },
          ]
        : settled
          ? []
          : [
              {
                command: "session.snooze",
                title: "snooze",
                disabled: (sync.data.permission[id]?.length ?? 0) > 0,
                onTrigger: (option: { value: string }) => {
                  if (isShelf(option.value)) return
                  dialog.replace(() => <DialogSessionSnooze
                    sessionID={option.value}
                    onDone={() => dialog.replace(() => <DialogSessionList />)}
                  />)
                },
              },
            ]),
      ...(settled
        ? [
            {
              command: "session.unsettle",
              title: "unsettle",
              onTrigger: (option: { value: string }) => {
                if (!isShelf(option.value)) void setArchived(option.value as string, false)
              },
            },
          ]
        : [
            {
              command: "session.settle",
              title: "settle",
              disabled: working,
              onTrigger: (option: { value: string }) => {
                if (!isShelf(option.value)) void setArchived(option.value as string, true)
              },
            },
          ]),
      ...(meta.completedAt !== undefined && !working && !settled
        ? [
            {
              command: "session.mark_unread",
              title: "unread",
              onTrigger: (option: { value: string }) => {
                if (!isShelf(option.value)) local.session.markUnread(option.value as string)
              },
            },
          ]
        : []),
    ]
  })


  return (
    <DialogSelect
      title="Sessions"
      options={options()}
      skipFilter={true}
      preserveSelection={true}
      current={currentSessionID()}
      emptyView={
        <box paddingLeft={3} paddingRight={3} paddingTop={1}>
          <text fg={theme.textMuted}>No sessions yet. Press escape and start one.</text>
        </box>
      }
      onFilter={setSearch}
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
        route.navigate({
          type: "session",
          sessionID: option.value,
        })
        dialog.clear()
      }}
      bindings={[
        {
          key: "alt+up",
          desc: "Move pinned session up",
          group: "Session",
          cmd: () => {
            const id = selectedID()
            if (!id || !local.session.isPinned(id)) return
            local.session.movePin(id, -1)
          },
        },
        {
          key: "alt+down",
          desc: "Move pinned session down",
          group: "Session",
          cmd: () => {
            const id = selectedID()
            if (!id || !local.session.isPinned(id)) return
            local.session.movePin(id, 1)
          },
        },
        {
          key: "ctrl+shift+g",
          desc: "Toggle sidebar shelf",
          group: "Session",
          cmd: () => toggleShelf(selectedID()),
        },
        {
          key: "ctrl+r",
          desc: "Rename session",
          group: "Session",
          cmd: renameSelected,
        },
        {
          key: "ctrl+d",
          desc: "Delete session",
          group: "Session",
          cmd: requestDelete,
        },
      ]}
      actions={actions()}
      footerHints={quickSwitchFooterHints()}
    />
  )
}

function quickSwitchRange(first: string, last: string) {
  const prefix = first.slice(0, -1)
  if (first.endsWith("1") && last === `${prefix}9`) return `${prefix}1-9`
  return `${first} through ${last}`
}
