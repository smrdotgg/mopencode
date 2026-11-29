/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { TextareaRenderable } from "@opentui/core"
import { testRender } from "@opentui/solid"
import { onMount } from "solid-js"
import { DialogSessionList } from "../../../src/component/dialog-session-list"
import { ConfigProvider } from "../../../src/config"
import { ArgsProvider } from "../../../src/context/args"
import { ClientProvider } from "../../../src/context/client"
import { DataProvider } from "../../../src/context/data"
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

function session(id: string, title: string, updated: number) {
  const time: { created: number; updated: number; archived?: number } = { created: updated, updated }
  return {
    id,
    projectID: "proj_test",
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time,
    title,
    location: { directory },
  }
}

async function renderSessionList(
  sessions: ReturnType<typeof session>[],
  handler?: FetchHandler,
  options: { current?: string; running?: string[]; newDesigns?: boolean } = {},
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
    return json({ data: sessions, cursor: {} })
  }, events)
  const temporary = await tmpdir()
  let storage!: ReturnType<typeof useStorage>
  let local!: ReturnType<typeof useLocal>
  let theme!: ReturnType<typeof useTheme>

  function Probe() {
    const dialog = useDialog()
    storage = useStorage()
    local = useLocal()
    theme = useTheme()
    onMount(() => dialog.replace(() => <DialogSessionList />))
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
                                    <DialogProvider>
                                      <Probe />
                                    </DialogProvider>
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
    get local() {
      return local
    },
    get theme() {
      return theme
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

  // Move from the active row past Working to the collapsed Snoozed shelf. The
  // action bar clears once a shelf row is selected, which tells us the selection moved.
  await setup.app.waitForFrame((frame) => frame.includes("pin/unpin"))
  setup.app.mockInput.pressArrow("down")
  setup.app.mockInput.pressArrow("down")
  await setup.app.waitForFrame((frame) => !frame.includes("pin/unpin"))
  setup.app.mockInput.pressKey("g", { ctrl: true, shift: true })
  await setup.app.waitForFrame((frame) => frame.includes("snoozed 1h"))

  setup.app.mockInput.pressKey("l", { ctrl: true, shift: true })
  await setup.app.waitForFrame((frame) => frame.includes("Active · 2"))
  expect(setup.local.session.meta("ses_a").snoozedUntil).toBeUndefined()
})
