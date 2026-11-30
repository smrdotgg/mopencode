/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { InputRenderable, TextareaRenderable } from "@opentui/core"
import { testRender } from "@opentui/solid"
import { onMount } from "solid-js"
import { DialogSessionList } from "../../../src/component/dialog-session-list"
import { ConfigProvider } from "../../../src/config"
import { ArgsProvider } from "../../../src/context/args"
import { ClipboardProvider } from "../../../src/context/clipboard"
import { ClientProvider } from "../../../src/context/client"
import { DataProvider, useData } from "../../../src/context/data"
import { Keymap } from "../../../src/context/keymap"
import { LocalProvider, useLocal } from "../../../src/context/local"
import { LocationProvider } from "../../../src/context/location"
import { PermissionProvider } from "../../../src/context/permission"
import { RouteProvider } from "../../../src/context/route"
import { TuiAppProvider } from "../../../src/context/runtime"
import { SessionTabsProvider } from "../../../src/context/session-tabs"
import { StorageProvider, useStorage } from "../../../src/context/storage"
import { ThemeProvider, useTheme } from "../../../src/context/theme"
import { DialogProvider, useDialog } from "../../../src/ui/dialog"
import { ToastProvider } from "../../../src/ui/toast"
import { createApi, createEventStream, createFetch, directory, json, type FetchHandler } from "../../fixture/tui-client"
import { emptyThemeSource, tmpdir } from "../../fixture/fixture"
import { TestTuiContexts } from "../../fixture/tui-environment"
import { createTuiResolvedConfig } from "../../fixture/tui-runtime"
import { activeOrderKeyBetween, impliedActiveOrderKey } from "../../../src/session-sidebar"

function session(
  id: string,
  title: string,
  updated: number,
  archived?: number,
  state: {
    idle?: number
    viewed?: number
    outcome?: "succeeded" | "failed" | "interrupted"
  } = {},
) {
  const time: { created: number; updated: number; idle?: number; viewed?: number; archived?: number } = {
    created: updated,
    updated,
    idle: state.idle,
    viewed: state.viewed,
    archived,
  }
  return {
    id,
    projectID: "proj_test",
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time,
    title,
    outcome: state.outcome,
    location: { directory },
  }
}

async function renderSessionList(
  sessions: ReturnType<typeof session>[],
  handler?: FetchHandler,
  options: {
    current?: string
    running?: string[]
    newDesigns?: boolean
    workingExitGraceMs?: number
  } = {},
) {
  const events = createEventStream()
  const calls = createFetch(async (url, request) => {
    const handled = await handler?.(url, request)
    if (handled) return handled
    if (url.pathname === "/api/session/active")
      return json({ data: Object.fromEntries((options.running ?? []).map((id) => [id, {}])) })
    const routed = sessions.find((session) => url.pathname === `/api/session/${session.id}`)
    if (routed && request.method === "GET") return json({ data: routed })
    if (url.pathname !== "/api/session") return undefined
    const parentID = url.searchParams.get("parentID")
    if (parentID && parentID !== "null") return json({ data: [], cursor: {} })
    const archived = url.searchParams.get("archived")
    const filtered =
      archived === null
        ? sessions
        : sessions.filter((session) => (session.time.archived !== undefined) === (archived === "true"))
    return json({ data: filtered, cursor: {} })
  }, events)
  const temporary = await tmpdir()
  let storage!: ReturnType<typeof useStorage>
  let local!: ReturnType<typeof useLocal>
  let theme!: ReturnType<typeof useTheme>
  let data!: ReturnType<typeof useData>
  let openList!: () => void
  let closeList!: () => void
  const copied: string[] = []

  function Probe() {
    const dialog = useDialog()
    storage = useStorage()
    local = useLocal()
    theme = useTheme()
    data = useData()
    const show = () => dialog.replace(() => <DialogSessionList workingExitGraceMs={options.workingExitGraceMs} />)
    openList = show
    closeList = () => dialog.clear()
    onMount(show)
    return null
  }

  const app = await testRender(
    () => (
      <TestTuiContexts paths={{ state: temporary.path, home: temporary.path }}>
        <TuiAppProvider value={{ name: "test", version: "test", channel: "test" }}>
          <StorageProvider>
            <ArgsProvider>
              <ConfigProvider
                config={createTuiResolvedConfig({
                  tabs: { mode: "off" },
                  animations: false,
                  experimental: { "new-designs": options.newDesigns ?? false },
                })}
              >
                <Keymap.Provider>
                  <ToastProvider>
                    <RouteProvider
                      initialRoute={
                        options.current ? { type: "session", sessionID: options.current } : { type: "home" }
                      }
                    >
                      <ClientProvider api={createApi(calls.fetch)}>
                        <PermissionProvider>
                          <DataProvider directory={directory}>
                            <LocationProvider>
                              <SessionTabsProvider>
                                <ThemeProvider mode="dark" source={emptyThemeSource}>
                                  <LocalProvider>
                                    <ClipboardProvider
                                      value={{
                                        read: async () => undefined,
                                        write: async (text) => {
                                          copied.push(text)
                                        },
                                      }}
                                    >
                                      <DialogProvider>
                                        <Probe />
                                      </DialogProvider>
                                    </ClipboardProvider>
                                  </LocalProvider>
                                </ThemeProvider>
                              </SessionTabsProvider>
                            </LocationProvider>
                          </DataProvider>
                        </PermissionProvider>
                      </ClientProvider>
                    </RouteProvider>
                  </ToastProvider>
                </Keymap.Provider>
              </ConfigProvider>
            </ArgsProvider>
          </StorageProvider>
        </TuiAppProvider>
      </TestTuiContexts>
    ),
    { width: 100, height: 30, kittyKeyboard: true },
  )
  app.renderer.start()

  return {
    app,
    path: temporary.path,
    get local() {
      return local
    },
    get theme() {
      return theme
    },
    get data() {
      return data
    },
    openDialog() {
      openList()
    },
    closeDialog() {
      closeList()
    },
    get copied() {
      return copied
    },
    async [Symbol.asyncDispose]() {
      app.renderer.destroy()
      await storage.flush()
      await temporary[Symbol.asyncDispose]()
    },
  }
}

test("pin toggle keeps the cursor on the toggled session", async () => {
  const now = Date.now()
  await using setup = await renderSessionList(
    ["E", "D", "C", "B", "A"].map((name, index) => session(`ses_${name}`, `session-${name}`, now - index * 1000)),
  )
  await setup.app.waitForFrame((frame) => frame.includes("session-A"))

  for (const _ of [1, 2, 3]) setup.app.mockInput.pressArrow("down")
  setup.app.mockInput.pressKey("f", { ctrl: true })
  await setup.app.waitForFrame((frame) => frame.includes("Pinned"))
  expect(setup.local.session.pinned()).toEqual(["ses_B"])

  setup.app.mockInput.pressKey("f", { ctrl: true })
  await setup.app.waitForFrame((frame) => !frame.includes("Pinned"))
  expect(setup.local.session.pinned()).toEqual([])
})

test("rename after arming delete prefills the session title", async () => {
  const renamed = Promise.withResolvers<unknown>()
  await using setup = await renderSessionList(
    [session("ses_disposable", "Disposable session", Date.now())],
    async (url, request) => {
      if (url.pathname !== "/api/session/ses_disposable" || request.method === "GET") return undefined
      renamed.resolve(await request.json())
      return json(session("ses_disposable", "Disposable session", Date.now()))
    },
  )
  await setup.app.waitForFrame((frame) => frame.includes("Disposable session"))

  setup.app.mockInput.pressKey("d", { ctrl: true })
  await setup.app.waitForFrame((frame) => frame.includes("again to confirm"))
  setup.app.mockInput.pressKey("r", { ctrl: true })
  const frame = await setup.app.waitForFrame(
    (frame) =>
      frame.includes("Rename session") && setup.app.renderer.currentFocusedRenderable instanceof TextareaRenderable,
  )
  expect(frame).toContain("Disposable session")
  expect(frame).not.toContain("again to confirm")

  setup.app.mockInput.pressEnter()
  expect(await renamed.promise).toMatchObject({ title: "Disposable session" })
})

test("a running current session keeps the current marker color on its spinner", async () => {
  const now = Date.now()
  await using setup = await renderSessionList(
    ["C", "B", "A"].map((name, index) => session(`ses_${name}`, `session-${name}`, now - index * 1000)),
    undefined,
    { current: "ses_B", running: ["ses_A", "ses_B"], newDesigns: true },
  )
  await setup.app.waitForFrame((frame) => frame.includes("session-C"))
  // Running sessions live behind the collapsed Working shelf, so expand it first.
  setup.local.session.toggleShelf("working")
  await setup.app.waitForFrame((frame) => frame.split("\n").filter((line) => line.includes("⋯")).length === 2)
  // The cursor stays on the top row, so the current row is drawn unselected.
  await setup.app.waitForFrame((frame) =>
    frame.split("\n").some((line) => line.includes("┃") && line.includes("session-C")),
  )

  const spinner = (title: string) =>
    setup.app
      .captureSpans()
      .lines.find((line) => line.spans.some((span) => span.text.includes(title)))
      ?.spans.find((span) => span.text.includes("⋯"))
      ?.fg.toInts()
  const selected = setup.theme.surface("dialog").text.formfield.selected.toInts()
  expect(spinner("session-B")).toEqual(selected)
  expect(spinner("session-A")).not.toEqual(selected)
})

test("settling archives a session and unsettle restores it", async () => {
  const now = Date.now()
  const sessions = [session("ses_a", "Session A", now), session("ses_b", "Session B", now - 1000)]
  const requests: Array<{ sessionID: string; archived: boolean }> = []
  await using setup = await renderSessionList(sessions, async (url, request) => {
    const match = url.pathname.match(/^\/api\/session\/([^/]+)$/)
    if (!match || request.method !== "PATCH") return undefined
    const body = (await request.json()) as { archived?: boolean }
    requests.push({ sessionID: match[1], archived: body.archived === true })
    const target = sessions.find((item) => item.id === match[1])
    if (target) target.time = { ...target.time, archived: body.archived ? Date.now() : undefined }
    return new Response(null, { status: 204 })
  })
  await setup.app.waitForFrame((frame) => frame.includes("Session A"))

  setup.app.mockInput.pressKey("o", { ctrl: true })
  await setup.app.waitForFrame((frame) => frame.includes("Active · 1"))
  await setup.app.waitForFrame((frame) => frame.includes("settle") || frame.includes("pin/unpin"))
  expect(requests).toEqual([{ sessionID: "ses_a", archived: true }])

  // The Settled shelf is last and collapsed; select its placeholder and expand it.
  for (const _ of [1, 2, 3]) setup.app.mockInput.pressArrow("down")
  await setup.app.waitForFrame((frame) => !frame.includes("pin/unpin"))
  setup.app.mockInput.pressKey("g", { ctrl: true, shift: true })
  await setup.app.waitForFrame((frame) => frame.includes("settled now"))

  setup.app.mockInput.pressKey("o", { ctrl: true, shift: true })
  await setup.app.waitForFrame((frame) => frame.includes("Active · 2"))
  expect(requests.at(-1)).toEqual({ sessionID: "ses_a", archived: false })
  expect(sessions[0].time.archived).toBeUndefined()
})

test("snoozing hides a session and waking restores it", async () => {
  const now = Date.now()
  await using setup = await renderSessionList([
    session("ses_a", "Session A", now),
    session("ses_b", "Session B", now - 1000),
  ])
  await setup.app.waitForFrame((frame) => frame.includes("Session A"))

  setup.app.mockInput.pressKey("l", { ctrl: true })
  await setup.app.waitForFrame((frame) => frame.includes("Snooze session"))
  setup.app.mockInput.pressEnter()
  await setup.app.waitForFrame((frame) => frame.includes("Active · 1") && frame.includes("Snoozed · 1"))
  expect(setup.local.session.meta("ses_a").snoozedUntil).toBeGreaterThan(now)

  // Expand the shelf and wait for its row. DialogSelect may keep the removed
  // placeholder as the selection target, so toggle the shelf directly.
  setup.local.session.toggleShelf("snoozed")
  await setup.app.waitForFrame((frame) => frame.includes("snoozed 1h"))
  setup.app.mockInput.pressArrow("down")
  await setup.app.waitForFrame((frame) => frame.includes("wake"))

  setup.app.mockInput.pressKey("l", { ctrl: true, shift: true })
  await setup.app.waitForFrame((frame) => frame.includes("Active · 2"))
  expect(setup.local.session.meta("ses_a").snoozedUntil).toBeUndefined()
})

async function waitFor(check: () => boolean, timeout = 2000) {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > timeout) throw new Error("timed out waiting for condition")
    await Bun.sleep(10)
  }
}

function lineIndex(frame: string, text: string) {
  return frame.split("\n").findIndex((line) => line.includes(text))
}

test("Active keeps a saved manual order and persists it once Working is off", async () => {
  const now = Date.now()
  await using setup = await renderSessionList([
    session("ses_A", "Session A", now),
    session("ses_B", "Session B", now - 1000),
    session("ses_C", "Session C", now - 2000),
  ])
  await setup.app.waitForFrame((frame) => frame.includes("Session A"))

  setup.app.mockInput.pressKey("w", { ctrl: true, shift: true })
  await setup.app.waitForFrame(() => !setup.local.session.workingShelf())
  expect(setup.local.session.workingShelf()).toBe(false)

  const orderKey = activeOrderKeyBetween(impliedActiveOrderKey(now - 1000), impliedActiveOrderKey(now - 2000))
  expect(orderKey).not.toBeNull()
  setup.local.session.setActiveOrderKey("ses_A", orderKey!)

  const frame = await setup.app.waitForFrame(
    (frame) => lineIndex(frame, "Session B") !== -1 && lineIndex(frame, "Session B") < lineIndex(frame, "Session A"),
  )
  expect(lineIndex(frame, "Session A")).toBeLessThan(lineIndex(frame, "Session C"))

  await setup.local.session.flush()
  const persisted = (await Bun.file(`${setup.path}/session.json`).json()) as {
    activeOrder: Record<string, string>
    workingShelf: boolean
  }
  expect(persisted.activeOrder.ses_A).toBe(orderKey!)
  expect(persisted.workingShelf).toBe(false)
})

test("a stopped run holds the Working shelf for the grace, then returns to the top of Active", async () => {
  const now = Date.now()
  await using setup = await renderSessionList(
    [session("ses_A", "Worker A", now - 5000), session("ses_B", "Recent B", now)],
    (url) => {
      if (url.pathname === "/api/session/active") return json({ data: { ses_A: {} } })
      return undefined
    },
    { workingExitGraceMs: 600 },
  )
  await setup.app.waitForFrame((frame) => frame.includes("Working · 1"))
  expect(setup.data.session.status("ses_A")).toBe("running")

  setup.data.session.setStatus("ses_A", "idle")
  await setup.app.waitForFrame((frame) => frame.includes("Working · 1"))
  const returned = await setup.app.waitForFrame((frame) => frame.includes("Active · 2"), {
    maxPasses: 120,
  })
  expect(lineIndex(returned, "Worker A")).toBeLessThan(lineIndex(returned, "Recent B"))
})

test("older sessions load from every open page and Settled grows without dropping rows", async () => {
  const now = Date.now()
  const openNew = session("ses_open_new", "Open new", now)
  const openOld = session("ses_open_old", "Open older", now - 1000)
  const settled = Array.from({ length: 101 }, (_, index) =>
    session(
      `ses_settled_${index}`,
      `Old session ${String(index).padStart(3, "0")}`,
      now - 10_000 - index * 1000,
      now - 10_000 - index * 1000,
    ),
  )
  await using setup = await renderSessionList([], (url) => {
    if (url.pathname !== "/api/session") return undefined
    const parentID = url.searchParams.get("parentID")
    if (parentID && parentID !== "null") return json({ data: [], cursor: {} })
    if (url.searchParams.get("archived") === "true") {
      const limit = Number(url.searchParams.get("limit") ?? 100)
      return json({
        data: settled.slice(0, limit),
        cursor: { next: limit < settled.length ? "settled-more" : undefined },
      })
    }
    const cursor = url.searchParams.get("cursor")
    if (cursor === "open-2") return json({ data: [openOld], cursor: {} })
    return json({ data: [openNew], cursor: { next: "open-2" } })
  })

  await setup.app.waitForFrame((frame) => frame.includes("Open older") && frame.includes("Open new"))
  setup.local.session.toggleShelf("settled")
  await setup.app.waitForFrame((frame) => frame.includes("Settled · 100+"))
  setup.app.mockInput.pressKey("m", { ctrl: true, shift: true })
  const loaded = await setup.app.waitForFrame((frame) => frame.includes("Settled · 101"))
  expect(loaded).toContain("Old session 000")
})

test("settling a pinned session clears its pin", async () => {
  const now = Date.now()
  const sessions = [session("ses_a", "Session A", now), session("ses_b", "Session B", now - 1000)]
  await using setup = await renderSessionList(sessions, async (url, request) => {
    const match = url.pathname.match(/^\/api\/session\/([^/]+)$/)
    if (!match || request.method !== "PATCH") return undefined
    const target = sessions.find((item) => item.id === match[1])
    if (target) target.time = { ...target.time, archived: Date.now() }
    return new Response(null, { status: 204 })
  })
  await setup.app.waitForFrame((frame) => frame.includes("Session A"))
  setup.app.mockInput.pressKey("f", { ctrl: true })
  await setup.app.waitForFrame((frame) => frame.includes("Pinned · 1"))
  setup.app.mockInput.pressKey("o", { ctrl: true })
  await setup.app.waitForFrame((frame) => frame.includes("Active · 1"))
  expect(setup.local.session.pinned()).toEqual([])

  setup.app.mockInput.pressKey("z", { ctrl: true })
  await setup.app.waitForFrame((frame) => frame.includes("Pinned · 1"))
  expect(setup.local.session.pinned()).toEqual(["ses_a"])
})

test("ctrl+z undoes a pin", async () => {
  const now = Date.now()
  await using setup = await renderSessionList([session("ses_a", "Session A", now)])
  await setup.app.waitForFrame((frame) => frame.includes("Session A"))
  setup.app.mockInput.pressKey("f", { ctrl: true })
  await setup.app.waitForFrame((frame) => frame.includes("Pinned · 1"))
  setup.app.mockInput.pressKey("z", { ctrl: true })
  await setup.app.waitForFrame((frame) => !frame.includes("Pinned · 1"))
  expect(setup.local.session.pinned()).toEqual([])
})

test("the sidebar can regenerate a session title", async () => {
  const now = Date.now()
  const updates: unknown[] = []
  await using setup = await renderSessionList([session("ses_a", "Session A", now)], async (url, request) => {
    if (url.pathname !== "/api/session/ses_a" || request.method !== "PATCH") return undefined
    updates.push(await request.json())
    return json(session("ses_a", "Session A", now))
  })
  await setup.app.waitForFrame((frame) => frame.includes("regenerate"))
  setup.app.mockInput.pressKey("r", { ctrl: true, shift: true })
  await waitFor(() => updates.length === 1)
  expect(updates[0]).toMatchObject({ title: "" })
})

test("a server-recorded completion reads as unseen Done after a restart", async () => {
  const now = Date.now()
  await using setup = await renderSessionList([
    session("ses_done", "Done session", now, undefined, {
      idle: now,
      viewed: now - 1000,
      outcome: "succeeded",
    }),
  ])
  await setup.app.waitForFrame((frame) => frame.includes("Done session"))
  const line = setup.app
    .captureSpans()
    .lines.find((line) => line.spans.some((span) => span.text.includes("Done session")))
  expect(line?.spans.some((span) => span.text.includes("●"))).toBe(true)
})

test("mark unread outranks a newer server viewed watermark", async () => {
  const now = Date.now()
  await using setup = await renderSessionList([
    session("ses_read", "Read session", now, undefined, {
      idle: now,
      viewed: now,
      outcome: "succeeded",
    }),
  ])
  await setup.app.waitForFrame((frame) => frame.includes("Read session"))
  let line = setup.app
    .captureSpans()
    .lines.find((line) => line.spans.some((span) => span.text.includes("Read session")))
  expect(line?.spans.some((span) => span.text.includes("●"))).toBe(false)

  setup.app.mockInput.pressKey("u", { ctrl: true, shift: true })
  await setup.app.waitForFrame(() => setup.local.session.isForcedUnread("ses_read"))
  await setup.app.waitForFrame((frame) => frame.includes("●"))
  line = setup.app.captureSpans().lines.find((line) => line.spans.some((span) => span.text.includes("Read session")))
  expect(line?.spans.some((span) => span.text.includes("●"))).toBe(true)
})

test("search loads older result pages on request", async () => {
  const now = Date.now()
  const matches = Array.from({ length: 51 }, (_, index) =>
    session(`ses_match_${index}`, `Match ${String(index).padStart(3, "0")}`, now - index * 1000),
  )
  const limits: number[] = []
  await using setup = await renderSessionList([], (url) => {
    if (url.pathname !== "/api/session") return undefined
    const query = url.searchParams.get("search")
    if (!query) return json({ data: [], cursor: {} })
    const limit = Number(url.searchParams.get("limit") ?? 50)
    limits.push(limit)
    return json({ data: matches.slice(0, limit), cursor: {} })
  })
  await setup.app.waitForFrame(() => setup.app.renderer.currentFocusedRenderable instanceof InputRenderable)
  await setup.app.mockInput.typeText("Match")
  await setup.app.waitForFrame((frame) => frame.includes("Match 000"))
  expect(limits.at(-1)).toBe(50)

  setup.app.mockInput.pressKey("m", { ctrl: true, shift: true })
  await waitFor(() => limits.includes(100))
  expect(limits.at(-1)).toBe(100)
})

test("a server-recorded failure reads as unseen Failed after a restart", async () => {
  const now = Date.now()
  await using setup = await renderSessionList([
    session("ses_failed", "Failed session", now, undefined, {
      idle: now,
      viewed: now - 1000,
      outcome: "failed",
    }),
  ])
  await setup.app.waitForFrame((frame) => frame.includes("Failed session"))
  const line = setup.app
    .captureSpans()
    .lines.find((line) => line.spans.some((span) => span.text.includes("Failed session")))
  expect(line?.spans.some((span) => span.text.includes("x"))).toBe(true)
})

test("the copy action offers the session path and ID", async () => {
  const now = Date.now()
  await using setup = await renderSessionList([session("ses_a", "Session A", now)])
  await setup.app.waitForFrame((frame) => frame.includes("Session A"))
  setup.app.mockInput.pressKey("c", { ctrl: true, shift: true })
  await setup.app.waitForFrame((frame) => frame.includes("Copy session") && frame.includes("Path"))
  setup.app.mockInput.pressEnter()
  await waitFor(() => setup.copied.length === 1)
  expect(setup.copied[0]).toBe(directory)
  expect(await setup.app.waitForFrame((frame) => frame.includes("Session A"))).not.toContain("Copy session")
})

test("Working grace and return ordering survive closing and reopening the dialog", async () => {
  const now = Date.now()
  await using setup = await renderSessionList(
    [session("ses_A", "Worker A", now - 5000), session("ses_B", "Recent B", now)],
    (url) => {
      if (url.pathname === "/api/session/active") return json({ data: { ses_A: {} } })
      return undefined
    },
    { workingExitGraceMs: 1500 },
  )
  await setup.app.waitForFrame((frame) => frame.includes("Working · 1"))
  setup.data.session.setStatus("ses_A", "idle")
  await setup.app.waitForFrame((frame) => frame.includes("Working · 1"))

  setup.closeDialog()
  await setup.app.waitForFrame((frame) => !frame.includes("Working · 1"))
  setup.openDialog()
  await setup.app.waitForFrame((frame) => frame.includes("Working · 1"))

  const returned = await setup.app.waitForFrame((frame) => frame.includes("Active · 2"), {
    maxPasses: 150,
  })
  expect(lineIndex(returned, "Worker A")).toBeLessThan(lineIndex(returned, "Recent B"))
})

test("a settled row can be marked unread without leaving Settled", async () => {
  const now = Date.now()
  const settled = session("ses_settled", "Settled session", now, now - 1000, {
    idle: now - 500,
    viewed: now - 2000,
    outcome: "succeeded",
  })
  await using setup = await renderSessionList([settled])
  await setup.app.waitForFrame((frame) => frame.includes("Settled · 1"))
  setup.local.session.toggleShelf("settled")
  await setup.app.waitForFrame((frame) => frame.includes("Settled session") && frame.includes("unread"))
  setup.app.mockInput.pressKey("u", { ctrl: true, shift: true })
  await setup.app.waitForFrame(() => setup.local.session.isForcedUnread("ses_settled"))
  const frame = await setup.app.waitForFrame((frame) => frame.includes("●"))
  expect(frame).toContain("Settled · 1")
})

test("un-settling preserves an unseen Done badge and anchors Active order", async () => {
  const now = Date.now()
  const settled = session("ses_settled", "Settled session", now, now - 1000, {
    idle: now - 500,
    viewed: now - 2000,
    outcome: "succeeded",
  })
  await using setup = await renderSessionList([settled], async (url, request) => {
    if (url.pathname !== "/api/session/ses_settled" || request.method !== "PATCH") return undefined
    settled.time = { ...settled.time, archived: undefined }
    return new Response(null, { status: 204 })
  })
  await setup.app.waitForFrame((frame) => frame.includes("Settled · 1"))
  setup.local.session.toggleShelf("settled")
  await setup.app.waitForFrame((frame) => frame.includes("Settled session") && frame.includes("unsettle"))
  setup.app.mockInput.pressKey("o", { ctrl: true, shift: true })
  const frame = await setup.app.waitForFrame((frame) => frame.includes("Active · 1") && frame.includes("●"))
  expect(setup.local.session.meta("ses_settled").unsettledAt).toBeGreaterThan(0)
  expect(frame).not.toContain("Settled · 1")
})

test("a remotely started retry shows Working over a stale failed server snapshot", async () => {
  const now = Date.now()
  const snapshot = session("ses_remote", "Remote retry", now, undefined, {
    idle: now - 5000,
    viewed: now - 6000,
    outcome: "failed",
  })
  await using setup = await renderSessionList([snapshot], undefined, { running: ["ses_remote"] })
  const frame = await setup.app.waitForFrame((frame) => frame.includes("Working · 1"))
  expect(setup.local.session.meta("ses_remote").failedAt).toBeUndefined()
  expect(frame).not.toContain("Active · 1")

  setup.local.session.toggleShelf("working")
  const expanded = await setup.app.waitForFrame((frame) => frame.includes("Remote retry"))
  expect(expanded).not.toMatch(/Remote retry\s+x/)
})
