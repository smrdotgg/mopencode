import { expect, test, type Locator, type Page } from "@playwright/test"
import type { OpenCodeEvent } from "@opencode/client/promise"
import { REMOTE_SERVER, SERVER, T0, project, provider, seed, session, sessionHref } from "../utils/app"
import { installSseTransport } from "../utils/sse-transport"
import { mockServers } from "../utils/mock-server"
import { mockWorkspace } from "../utils/workspace"

// The permanent T3 session rail in the web/desktop sidebar. The suite mounts the real app on the Windows desktop
// platform fixture because that fixture is the only one that passes a server and a route without a live backend.
test.use({ viewport: { width: 1440, height: 900 } })

const sidebar = (page: Page) => page.locator('[data-component="t3-sidebar"]')

const row = (page: Page, title: string) => sidebar(page).locator("[data-t3-row]").filter({ hasText: title })

const shelf = (page: Page, name: "working" | "snoozed" | "settled") => sidebar(page).locator(`[data-shelf="${name}"]`)

const shelfToggle = (page: Page, name: "working" | "snoozed" | "settled") => shelf(page, name).getByRole("button")

const shelfBody = (page: Page, name: "working" | "snoozed" | "settled") =>
  sidebar(page).locator(`[data-shelf-body="${name}"]`)

async function box(locator: Locator) {
  const value = await locator.boundingBox()

  if (!value) throw new Error("Element is not measurable")

  return value
}

const layoutStorage = {
  tabs: [],
  settings: { appearance: { tabLayout: "vertical" }, general: { sidebarOrganize: "sessions" } },
}

async function drag(page: Page, from: Locator, to: Locator) {
  const source = await from.boundingBox()
  const target = await to.boundingBox()

  if (!source || !target) throw new Error("Drag endpoints are not measurable")

  const x = source.x + 60
  const fromY = source.y + source.height / 2
  const toY = target.y + target.height / 2

  await page.mouse.move(x, fromY)
  await page.mouse.down()

  for (let step = 1; step <= 12; step += 1) await page.mouse.move(x, fromY + (toY - fromY) * (step / 12))

  await page.mouse.up()
}

// Arm before the gesture: resolves after the archive update reached the server and the client applied its answer.
// The success handler runs in the page's microtask queue, so a frame boundary is a later task and the row already
// holds the confirmed arrangement when the assertion reads it.
async function archiveSettled(page: Page, sessionID: string) {
  await page.waitForResponse(
    (item) => item.request().method() === "PATCH" && new URL(item.url()).pathname === `/api/session/${sessionID}`,
  )

  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  )
}

async function mount(page: Page, sessionID: string, expectRail = true) {
  await page.goto(
    `/e2e/utils/windows-menu.html?${new URLSearchParams({
      server: SERVER,
      path: sessionHref(sessionID, "sidecar"),
    })}`,
  )

  if (expectRail) await expect(sidebar(page)).toBeVisible()
}

test("shows working, done, failed and settled sessions and searches titles", async ({ page }) => {
  await mockWorkspace(page, {
    name: "T3Sections",
    sessions: [
      {
        id: "ses_t3_active",
        title: "Active board",
        time: { created: T0, updated: T0 + 10 },
      },
      {
        id: "ses_t3_done",
        title: "Done report",
        outcome: "succeeded",
        time: { created: T0, updated: T0 + 20, idle: T0 + 20, viewed: T0 },
      },
      {
        id: "ses_t3_failed",
        title: "Failed report",
        outcome: "failed",
        time: { created: T0, updated: T0 + 30, idle: T0 + 30, viewed: T0 },
      },
      {
        id: "ses_t3_working",
        title: "Working agent",
        time: { created: T0, updated: T0 + 40 },
      },
      {
        id: "ses_t3_settled",
        title: "Settled report",
        time: { created: T0, updated: T0 + 50, archived: T0 + 60 },
      },
    ],
    sessionStatus: { ses_t3_working: { type: "running" } },
    seed: {
      tabs: [],
      settings: { appearance: { tabLayout: "vertical" }, general: { sidebarOrganize: "sessions" } },
    },
  })

  await mount(page, "ses_t3_active")

  // The rail keeps the app's permanent navigation and adds the T3 sections under it.
  const nav = page.locator('[data-slot="vertical-tabs-sidebar"]')
  await expect(nav.getByRole("button", { name: "Home", exact: true })).toBeVisible()
  await expect(nav.getByRole("button", { name: "Search sessions", exact: true })).toBeVisible()
  await expect(nav.getByRole("button", { name: "Automations", exact: true })).toBeVisible()
  await expect(nav.getByRole("button", { name: "New session", exact: true })).toBeVisible()

  await expect(sidebar(page).locator("[data-t3-row]")).toHaveCount(3)
  await expect(row(page, "Active board")).toHaveAttribute("data-status", "ready")
  await expect(row(page, "Done report")).toHaveAttribute("data-status", "done")
  await expect(row(page, "Failed report")).toHaveAttribute("data-status", "failed")

  const working = sidebar(page).locator('[data-shelf="working"]')
  await expect(working.getByRole("button", { name: /Working/ })).toContainText("1")
  await working.getByRole("button", { name: /Working/ }).click()
  await expect(row(page, "Working agent")).toBeVisible()
  await expect(row(page, "Working agent")).toHaveAttribute("data-status", "working")

  const settled = sidebar(page).locator('[data-shelf="settled"]')
  await settled.getByRole("button", { name: /Settled/ }).click()
  await expect(row(page, "Settled report")).toBeVisible()
  await expect(row(page, "Settled report")).toHaveAttribute("data-section", "settled")

  const search = sidebar(page).getByPlaceholder("Search sessions")
  await search.fill("Done")
  await expect(sidebar(page).locator("[data-t3-row]")).toHaveCount(1)
  await expect(row(page, "Done report")).toBeVisible()
  await expect(row(page, "Active board")).toHaveCount(0)
  await search.fill("nothing matches this")
  await expect(sidebar(page)).toContainText("No sessions found")
  await search.fill("")
  // Working and Settled stay expanded from the checks above.
  await expect(sidebar(page).locator("[data-t3-row]")).toHaveCount(5)
})

test("pins, snoozes and settles sessions, and keeps them across reloads", async ({ page }) => {
  const workspace = await mockWorkspace(page, {
    name: "T3Actions",
    sessions: [
      { id: "ses_t3_a", title: "Alpha session", time: { created: T0, updated: T0 + 10 } },
      { id: "ses_t3_b", title: "Beta session", time: { created: T0, updated: T0 + 20 } },
    ],
    seed: {
      tabs: [],
      settings: { appearance: { tabLayout: "vertical" }, general: { sidebarOrganize: "sessions" } },
    },
  })

  await mount(page, "ses_t3_a")
  await expect(sidebar(page).locator("[data-t3-row]")).toHaveCount(2)

  // A new pin goes on top of the saved order and survives a reload.
  await row(page, "Alpha session").hover()
  await row(page, "Alpha session").getByRole("button", { name: "Pin", exact: true }).click()
  await expect(sidebar(page).locator("[data-t3-row]").first()).toContainText("Alpha session")
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("opencode.global.dat:sidebar.recent") ?? ""))
    .toContain("ses_t3_a")

  await page.reload()
  await expect(sidebar(page)).toBeVisible()
  await expect(sidebar(page).locator("[data-t3-row]").first()).toContainText("Alpha session")

  // Snooze hides the row behind the Snoozed shelf and survives a reload.
  await row(page, "Alpha session").hover()
  await row(page, "Alpha session").getByRole("button", { name: "Snooze", exact: true }).click()
  await page.getByRole("menuitem", { name: "In 1 hour" }).click()
  // A collapsed shelf keeps the route session visible, as T3's route row does.
  await expect(row(page, "Alpha session")).toHaveAttribute("data-section", "snoozed")
  const snoozed = sidebar(page).locator('[data-shelf="snoozed"]')
  await expect(snoozed.getByRole("button", { name: /Snoozed/ })).toContainText("1")

  await page.reload()
  await expect(sidebar(page)).toBeVisible()
  await expect(
    sidebar(page)
      .locator('[data-shelf="snoozed"]')
      .getByRole("button", { name: /Snoozed/ }),
  ).toContainText("1")
  await sidebar(page)
    .locator('[data-shelf="snoozed"]')
    .getByRole("button", { name: /Snoozed/ })
    .click()
  await expect(row(page, "Alpha session")).toHaveAttribute("data-section", "snoozed")

  // Waking opens the row again immediately.
  await row(page, "Alpha session").hover()
  await row(page, "Alpha session").getByRole("button", { name: "Wake now" }).click()
  // The pin survives the snooze, so waking returns the row to Pinned.
  await expect(row(page, "Alpha session")).toHaveAttribute("data-section", "pinned")
  await expect(sidebar(page).locator('[data-shelf="snoozed"]')).toHaveCount(0)

  // Settle archives the session natively, then un-settling returns it to Active.
  await row(page, "Beta session").hover()
  await row(page, "Beta session").getByRole("button", { name: "Session actions" }).click()
  await page.getByRole("menuitem", { name: "Settle", exact: true }).click()
  await expect(row(page, "Beta session")).toHaveCount(0)
  await expect(
    sidebar(page)
      .locator('[data-shelf="settled"]')
      .getByRole("button", { name: /Settled/ }),
  ).toContainText("1")
  expect(workspace.sessions.find((session) => session.id === "ses_t3_b")?.time).toHaveProperty("archived")

  await page.reload()
  await expect(sidebar(page)).toBeVisible()

  const settled = sidebar(page)
    .locator('[data-shelf="settled"]')
    .getByRole("button", { name: /Settled/ })

  await expect(settled).toContainText("1")
  await settled.click()
  await row(page, "Beta session").hover()
  await row(page, "Beta session").getByRole("button", { name: "Session actions" }).click()
  await page.getByRole("menuitem", { name: "Un-settle", exact: true }).click()
  await expect(row(page, "Beta session")).toHaveAttribute("data-section", "active")
  // SAFETY: the archive handler mutates this fixture's optional `time.archived`; no other shape is read here.
  expect(
    (workspace.sessions.find((session) => session.id === "ses_t3_b")?.time as { archived?: number } | undefined)
      ?.archived,
  ).toBeUndefined()
})

test("drags pinned rows into a saved order", async ({ page }) => {
  await mockWorkspace(page, {
    name: "T3Drag",
    sessions: [
      { id: "ses_t3_a", title: "Alpha session", time: { created: T0, updated: T0 + 10 } },
      { id: "ses_t3_b", title: "Beta session", time: { created: T0, updated: T0 + 20 } },
      { id: "ses_t3_c", title: "Gamma session", time: { created: T0, updated: T0 + 30 } },
    ],
    seed: {
      tabs: [],
      settings: { appearance: { tabLayout: "vertical" }, general: { sidebarOrganize: "sessions" } },
    },
  })

  await mount(page, "ses_t3_a")
  const rows = sidebar(page).locator("[data-t3-row]")

  await row(page, "Alpha session").hover()
  await row(page, "Alpha session").getByRole("button", { name: "Pin", exact: true }).click()
  await expect(rows.first()).toContainText("Alpha session")
  await row(page, "Beta session").hover()
  await row(page, "Beta session").getByRole("button", { name: "Pin", exact: true }).click()
  await expect(rows.first()).toContainText("Beta session")

  const from = await rows.filter({ hasText: "Beta session" }).boundingBox()
  const to = await rows.filter({ hasText: "Alpha session" }).boundingBox()

  if (!from || !to) throw new Error("Pinned rows are not measurable")

  await page.mouse.move(from.x + 60, from.y + from.height / 2)
  await page.mouse.down()

  for (let step = 1; step <= 12; step += 1)
    await page.mouse.move(
      from.x + 60,
      from.y + from.height / 2 + (to.y + to.height / 2 - (from.y + from.height / 2)) * (step / 12),
    )

  await page.mouse.up()

  await expect(rows.first()).toContainText("Alpha session")
  await expect(rows.nth(1)).toContainText("Beta session")
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("opencode.global.dat:sidebar.recent") ?? ""))
    .toMatch(/ses_t3_a.*ses_t3_b/)
})

test("manual Active drag writes a fractional order, and the row menu moves it back", async ({ page }) => {
  await mockWorkspace(page, {
    name: "T3ActiveDrag",
    sessions: [
      { id: "ses_t3_a", title: "Alpha session", time: { created: T0 + 10, updated: T0 + 10 } },
      { id: "ses_t3_b", title: "Beta session", time: { created: T0 + 20, updated: T0 + 20 } },
      { id: "ses_t3_c", title: "Gamma session", time: { created: T0 + 30, updated: T0 + 30 } },
    ],
    seed: {
      tabs: [],
      settings: { appearance: { tabLayout: "vertical" }, general: { sidebarOrganize: "sessions" } },
      storage: { "opencode.global.dat:sidebar.t3": { workingShelf: false } },
    },
  })

  await mount(page, "ses_t3_a")
  const rows = sidebar(page).locator("[data-t3-row]")
  const alpha = row(page, "Alpha session")
  const gamma = row(page, "Gamma session")

  // With Working off, Active follows its implied fractional keys: newest first.
  await expect(rows.first()).toContainText("Gamma session")
  await drag(page, alpha, gamma)
  await expect(rows.first()).toContainText("Alpha session")
  await expect(rows.nth(1)).toContainText("Gamma session")

  const orders = () =>
    page.evaluate(() => {
      const value = JSON.parse(localStorage.getItem("opencode.global.dat:sidebar.t3") ?? "{}")

      return Object.keys(value.activeOrder ?? {}).filter((key) => key.endsWith("\u0000ses_t3_a")).length
    })

  await expect.poll(orders).toBe(1)

  await alpha.hover()
  await alpha.getByRole("button", { name: "Session actions" }).click()
  await page.getByRole("menuitem", { name: "Move down", exact: true }).click()
  await expect(rows.first()).toContainText("Gamma session")
  await expect(rows.nth(1)).toContainText("Alpha session")
})

test("a settled row dropped into manual Active keeps its dropped position after the archive settles", async ({ page }) => {
  const workspace = await mockWorkspace(page, {
    name: "T3SettledActive",
    sessions: [
      { id: "ses_t3_a", title: "Alpha session", time: { created: T0 + 10, updated: T0 + 10, archived: T0 + 60 } },
      { id: "ses_t3_b", title: "Beta session", time: { created: T0 + 20, updated: T0 + 20 } },
      { id: "ses_t3_c", title: "Gamma session", time: { created: T0 + 30, updated: T0 + 30 } },
      { id: "ses_t3_d", title: "Delta session", time: { created: T0 + 40, updated: T0 + 40 } },
      { id: "ses_t3_e", title: "Epsilon session", time: { created: T0 + 50, updated: T0 + 50 } },
    ],
    seed: {
      tabs: [],
      settings: { appearance: { tabLayout: "vertical" }, general: { sidebarOrganize: "sessions" } },
      storage: { "opencode.global.dat:sidebar.t3": { workingShelf: false } },
    },
  })

  await mount(page, "ses_t3_b")
  const rows = sidebar(page).locator("[data-t3-row]")
  const alpha = row(page, "Alpha session")
  const beta = row(page, "Beta session")

  await sidebar(page)
    .locator('[data-shelf="settled"]')
    .getByRole("button", { name: /Settled/ })
    .click()
  await expect(alpha).toHaveAttribute("data-section", "settled")
  await expect(rows.first()).toContainText("Epsilon session")

  // SAFETY: the mock session stores OpenCode's `time` object plus the optional archive marker this test sets.
  const alphaArchived = () =>
    (workspace.sessions.find((item) => item.id === "ses_t3_a")?.time as { archived?: number } | undefined)?.archived

  // Drop between Gamma and Beta, below the two newer rows. The un-archive answer must keep that manual position;
  // the old code applied the arrangement captured before the move, which sorted the row back to the top.
  const unarchived = archiveSettled(page, "ses_t3_a")
  await drag(page, alpha, beta)
  await expect(alpha).toHaveAttribute("data-section", "active")

  await unarchived
  await expect.poll(alphaArchived).toBeUndefined()
  await expect(rows.nth(0)).toContainText("Epsilon session")
  await expect(rows.nth(1)).toContainText("Delta session")
  await expect(rows.nth(2)).toContainText("Gamma session")
  await expect(rows.nth(3)).toContainText("Alpha session")
  await expect(rows.nth(4)).toContainText("Beta session")
})

test("an open snooze menu stays usable across the minute tick", async ({ page }) => {
  const minuteStart = Math.floor(T0 / 60_000) * 60_000

  await page.clock.install({ time: new Date(minuteStart + 50_000) })
  await mockWorkspace(page, {
    name: "T3SnoozeTick",
    sessions: [{ id: "ses_t3_a", title: "Alpha session", time: { created: T0, updated: T0 + 10 } }],
    seed: {
      tabs: [],
      settings: { appearance: { tabLayout: "vertical" }, general: { sidebarOrganize: "sessions" } },
    },
  })

  await mount(page, "ses_t3_a")
  const alpha = row(page, "Alpha session")
  await alpha.hover()
  await alpha.getByRole("button", { name: "Snooze", exact: true }).click()

  const inHour = page.getByRole("menuitem", { name: "In 1 hour" })
  await expect(inHour).toBeVisible()
  await page.clock.fastForward(15_000)
  await expect(inHour).toBeVisible()
  await inHour.click()
  await expect(alpha).toHaveAttribute("data-section", "snoozed")
})

test("refreshing the rail after several pages loads page one for create, retry and reconnect", async ({ page }) => {
  let failActiveRefresh = false
  const listRequests: { archived: boolean; cursor?: string; search?: string }[] = []

  const sessions = Array.from({ length: 130 }, (_, index) => ({
    id: `ses_t3_page_${index}`,
    title: `Page session ${index}`,
    time: { created: T0 + index, updated: T0 + index },
  }))

  const transport = await installSseTransport(page, { server: SERVER })

  const workspace = await mockWorkspace(page, {
    name: "T3Pages",
    sessions,
    sessionListFailures: (input) => {
      listRequests.push(input)

      return failActiveRefresh && !input.archived && input.cursor === undefined
    },
    seed: {
      tabs: [],
      settings: { appearance: { tabLayout: "vertical" }, general: { sidebarOrganize: "sessions" } },
    },
  })

  await mount(page, "ses_t3_page_129")
  const connection = await transport.waitForConnection()
  const rows = sidebar(page).locator("[data-t3-row]")
  const more = sidebar(page).getByRole("button", { name: "Show more sessions", exact: true })

  const loadAllPages = async (expected: number) => {
    await more.click()
    await expect(rows).toHaveCount(100)
    await more.click()
    await expect(rows).toHaveCount(expected)
    await expect(more).toHaveCount(0)
  }

  await expect(rows).toHaveCount(50)
  await loadAllPages(130)

  const created = session({
    id: "ses_t3_page_new",
    title: "Fresh page session",
    directory: workspace.directory,
    created: T0 + 1000,
  })

  workspace.sessions.push(created)
  await workspace.push([
    {
      id: "evt_t3_page_created",
      created: T0 + 1000,
      type: "session.created",
      location: { directory: workspace.directory },
      durable: { aggregateID: created.id, seq: 1, version: 1 },
      data: {
        sessionID: created.id,
        projectID: workspace.projectID,
        location: { directory: workspace.directory },
        slug: created.slug,
        version: created.version,
      },
    },
  ])

  // The refresh is page one (including the new row), not the cursor left by the last Show more.
  await expect(rows).toHaveCount(50)
  await expect(rows.first()).toContainText("Fresh page session")
  await expect(rows.last()).toContainText("Page session 81")

  // A failed first-page refresh keeps the long list; Try again asks for page one, not the old cursor.
  await loadAllPages(131)
  failActiveRefresh = true
  await transport.disconnect()
  const reconnected = await transport.waitForConnection({ after: connection.id })
  await expect(sidebar(page).getByRole("button", { name: "Try again", exact: true })).toBeVisible()
  await expect(rows).toHaveCount(131)
  failActiveRefresh = false
  await sidebar(page).getByRole("button", { name: "Try again", exact: true }).click()
  await expect(rows).toHaveCount(50)

  // A reconnect also refreshes page one after the list has grown past two pages.
  await loadAllPages(131)
  await transport.disconnect()
  await transport.waitForConnection({ after: reconnected.id })
  await expect(rows).toHaveCount(50)
  await expect(rows.first()).toContainText("Fresh page session")
})

test("row hints, search traversal, title regeneration and Find in thread use the native actions", async ({ page }) => {
  const workspace = await mockWorkspace(page, {
    name: "T3Actions",
    sessions: [
      { id: "ses_t3_a", title: "Alpha session", time: { created: T0, updated: T0 + 10 } },
      { id: "ses_t3_b", title: "Beta session", time: { created: T0, updated: T0 + 20 } },
    ],
    seed: {
      tabs: [],
      settings: { appearance: { tabLayout: "vertical" }, general: { sidebarOrganize: "sessions" } },
    },
  })

  await mount(page, "ses_t3_a")
  const rows = sidebar(page).locator("[data-t3-row]")

  // Holding the platform modifier asks createSessionRowNavigation for its hints, and the row renders the number.
  await page.keyboard.down("Control")
  await expect(rows.first().locator("kbd")).toHaveText("1")
  await page.keyboard.up("Control")
  await expect(rows.first().locator("kbd")).toHaveCount(0)

  const search = sidebar(page).getByRole("textbox", { name: "Search sessions" })
  await search.fill("session")
  await expect(rows).toHaveCount(2)

  // ArrowUp wraps to the last result; ArrowDown from there returns to the first.
  await search.press("ArrowUp")
  await expect(rows.last()).toHaveAttribute("data-search-highlighted", "")
  await search.click()
  await search.press("ArrowDown")
  await expect(rows.first()).toHaveAttribute("data-search-highlighted", "")
  await search.fill("")
  await expect(rows).toHaveCount(2)

  const beta = row(page, "Beta session")
  await beta.hover()
  await beta.getByRole("button", { name: "Session actions" }).click()
  await page.getByRole("menuitem", { name: "Find in thread", exact: true }).click()

  const find = page.locator('[data-component="timeline-search-bar"]')
  await expect(find).toBeVisible()
  await expect(find.getByRole("searchbox")).toBeFocused()

  await beta.hover()
  await beta.getByRole("button", { name: "Session actions" }).click()
  await page.getByRole("menuitem", { name: "Regenerate title", exact: true }).click()

  // Regenerating is the native title regeneration request: an empty title asks the server to derive it again.
  await expect.poll(() => workspace.sessions.find((item) => item.id === "ses_t3_b")?.title).toBe("")
})

test("settle Undo restores the arrangement, and a failed Undo stays Settled", async ({ page }) => {
  let failUnarchive = false

  const workspace = await mockWorkspace(page, {
    name: "T3ArchiveUndo",
    sessions: [
      { id: "ses_t3_a", title: "Alpha session", time: { created: T0, updated: T0 + 10 } },
      { id: "ses_t3_b", title: "Beta session", time: { created: T0, updated: T0 + 20 } },
    ],
    sessionUpdateFailure: ({ update }) => {
      if (!failUnarchive || update.archived !== false) return
      failUnarchive = false

      return "The undo request failed"
    },
    seed: {
      tabs: [],
      settings: { appearance: { tabLayout: "vertical" }, general: { sidebarOrganize: "sessions" } },
    },
  })

  await mount(page, "ses_t3_a")
  const rows = sidebar(page).locator("[data-t3-row]")
  const settled = sidebar(page).locator('[data-shelf="settled"]')

  await settled.getByRole("button", { name: /Settled/ }).click()
  await row(page, "Beta session").hover()
  await row(page, "Beta session").getByRole("button", { name: "Pin", exact: true }).click()
  await expect(rows.first()).toContainText("Beta session")

  await row(page, "Beta session").hover()
  await row(page, "Beta session").getByRole("button", { name: "Session actions" }).click()
  await page.getByRole("menuitem", { name: "Settle", exact: true }).click()
  await expect(row(page, "Beta session")).toHaveAttribute("data-section", "settled")
  await page
    .locator('[data-testid^="toast-v2"]')
    .filter({ hasText: "Settled" })
    .getByRole("button", { name: "Undo", exact: true })
    .click()

  // A successful Undo restores the pin, not merely the Active section.
  await expect(row(page, "Beta session")).toHaveAttribute("data-section", "pinned")
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("opencode.global.dat:sidebar.recent") ?? ""))
    .toContain("ses_t3_b")

  // Settle again, then fail the Undo. The server stays archived, so the rail must stay Settled.
  await row(page, "Beta session").hover()
  await row(page, "Beta session").getByRole("button", { name: "Session actions" }).click()
  await page.getByRole("menuitem", { name: "Settle", exact: true }).click()
  await expect(row(page, "Beta session")).toHaveAttribute("data-section", "settled")
  failUnarchive = true
  await page
    .locator('[data-testid^="toast-v2"]')
    .filter({ hasText: "Settled" })
    .getByRole("button", { name: "Undo", exact: true })
    .click()

  await expect(row(page, "Beta session")).toHaveAttribute("data-section", "settled")
  await expect(settled.getByRole("button", { name: /Settled/ })).toContainText("1")
  expect(workspace.sessions.find((item) => item.id === "ses_t3_b")?.time).toHaveProperty("archived")
})

test("a stale reconcile after a failed Settle cannot override a successful Undo", async ({ page }) => {
  let holdGet = false
  let failSettle = true

  let releaseGet = () => {}

  let getArrived = () => {}

  const arrived = new Promise<void>((resolve) => (getArrived = resolve))
  const released = new Promise<void>((resolve) => (releaseGet = resolve))
  let workspace: Awaited<ReturnType<typeof mockWorkspace>> | undefined

  workspace = await mockWorkspace(page, {
    name: "T3ArchiveRace",
    sessions: [
      { id: "ses_t3_a", title: "Alpha session", time: { created: T0, updated: T0 + 10 } },
      { id: "ses_t3_b", title: "Beta session", time: { created: T0, updated: T0 + 20 } },
    ],
    sessionUpdateFailure: ({ sessionID, update }) => {
      if (!failSettle || sessionID !== "ses_t3_b" || update.archived !== true) return
      failSettle = false
      // The server applies the archive but answers with a failure, as the race's reconcile assumes.
      const target = workspace?.sessions.find((item) => item.id === sessionID)

      // SAFETY: the mock session stores OpenCode's `time` object plus the optional archive marker this test sets.
      const time = target?.time as { created: number; updated: number; archived?: number } | undefined

      if (time) time.archived = Date.now()

      return "The settle response failed"
    },
    beforeSessionGetResponse: async (sessionID) => {
      if (!holdGet || sessionID !== "ses_t3_b") return
      holdGet = false
      getArrived()
      await released
    },
    seed: {
      tabs: [],
      settings: { appearance: { tabLayout: "vertical" }, general: { sidebarOrganize: "sessions" } },
    },
  })

  await mount(page, "ses_t3_a")
  const beta = row(page, "Beta session")
  const settled = sidebar(page).locator('[data-shelf="settled"]')

  const betaTime = () => {
    const item = workspace?.sessions.find((session) => session.id === "ses_t3_b")

    if (!item) throw new Error("The Beta session is missing from the mock")

    // SAFETY: the mock session stores OpenCode's `time` object plus the optional archive marker this test sets.
    return item.time as { created: number; updated: number; archived?: number }
  }

  holdGet = true
  await beta.hover()
  await beta.getByRole("button", { name: "Session actions" }).click()
  await page.getByRole("menuitem", { name: "Settle", exact: true }).click()
  await arrived

  // The Undo reaches the server and unarchives before the failed Settle's reconcile GET answers.
  await page
    .locator('[data-testid^="toast-v2"]')
    .filter({ hasText: "Settled" })
    .getByRole("button", { name: "Undo", exact: true })
    .click()
  await expect.poll(() => betaTime().archived).toBeUndefined()

  releaseGet()
  // The GET still carries the pre-Undo snapshot. It may refresh the fallback, never the row.
  await expect(beta).toHaveAttribute("data-section", "active")
  await expect(settled.getByRole("button", { name: /Settled/ })).toContainText("0")
  expect(betaTime().archived).toBeUndefined()
})

test("fresh settings mount the T3 rail", async ({ page }) => {
  await mockWorkspace(page, {
    name: "T3Fresh",
    sessions: [{ id: "ses_t3_fresh", title: "Fresh settings session", time: { created: T0, updated: T0 } }],
    freshLayout: true,
    seed: { tabs: [] },
  })

  await mount(page, "ses_t3_fresh")
  await expect(page.locator('[data-slot="vertical-tabs-sidebar"]')).toBeVisible()
  await expect(sidebar(page)).toBeVisible()
  await expect(row(page, "Fresh settings session")).toBeVisible()
})

test("the Tabs organization keeps the plain vertical tab strip without the T3 rail", async ({ page }) => {
  await mockWorkspace(page, {
    name: "T3Tabs",
    sessions: [{ id: "ses_t3_tabs", title: "Plain tabs session", time: { created: T0, updated: T0 } }],
    seed: {
      tabs: [],
      settings: { appearance: { tabLayout: "vertical" }, general: { sidebarOrganize: "tabs" } },
    },
  })

  await mount(page, "ses_t3_tabs", false)
  const nav = page.locator('[data-slot="vertical-tabs-sidebar"]')
  await expect(nav).toBeVisible()
  await expect(nav).toContainText("Plain tabs session")
  await expect(page.locator('[data-slot="titlebar-tabs"]')).toHaveCount(0)
  await expect(sidebar(page)).toHaveCount(0)
})

test("row details, hover preview and double-click rename use real project and environment data", async ({ page }) => {
  const localProject = project({ id: "proj_local", directory: "C:/OpenCode/T3Details", name: "Local Project" })
  const remoteProject = project({ id: "proj_remote", directory: "/remote/rail", name: "Remote Project" })

  await mockServers(page, {
    [SERVER]: {
      directory: "C:/OpenCode/T3Details",
      project: localProject,
      provider: provider(),
      sessions: [
        session({
          id: "ses_t3_local",
          title: "Local details",
          projectID: "proj_local",
          directory: "C:/OpenCode/T3Details",
          model: { id: "local-model", providerID: "local" },
        }),
      ],
      pageMessages: () => ({ items: [] }),
    },
    [REMOTE_SERVER]: {
      directory: "/remote/rail",
      project: remoteProject,
      provider: provider(),
      sessions: [
        session({
          id: "ses_t3_remote",
          title: "Remote details",
          projectID: "proj_remote",
          directory: "/remote/rail",
          model: { id: "gpt-test", providerID: "openai" },
        }),
      ],
      pageMessages: () => ({ items: [] }),
      vcs: { current: "feature/rail", default: "main" },
    },
  })
  await seed(page, {
    servers: [{ url: REMOTE_SERVER, name: "Remote box" }],
    tabs: [],
    settings: { appearance: { tabLayout: "vertical" }, general: { sidebarOrganize: "sessions" } },
  })

  await mount(page, "ses_t3_local")
  const remote = row(page, "Remote details")

  // The default row carries the real project, selected provider/model and remote environment label.
  await expect(remote).toContainText("Remote Project")
  await expect(remote).toContainText("openai/gpt-test")
  await expect(remote).toContainText("Remote box")

  // Hovering asks the Location for its cached VCS branch and shows the same real data in the preview.
  await remote.hover()
  const preview = page.locator("[data-t3-preview]")
  await expect(preview).toContainText("Remote Project")
  await expect(preview).toContainText("openai/gpt-test")
  await expect(preview).toContainText("feature/rail")
  await expect(preview).toContainText("/remote/rail")

  await page.mouse.move(5, 5)
  await expect(preview).toHaveCount(0)

  // T3 opens its inline rename on double click. OpenCode uses the shared rename dialog.
  await remote.dblclick()
  await expect(page.getByRole("dialog").getByRole("textbox", { name: "Rename session" })).toBeVisible()
})

test("dropping files on a row attaches them to that session", async ({ page }) => {
  const writes: { path: string; directory: string; body: string }[] = []

  await mockWorkspace(page, {
    name: "T3Drop",
    sessions: [
      { id: "ses_t3_a", title: "Alpha session", time: { created: T0, updated: T0 + 10 } },
      { id: "ses_t3_b", title: "Beta session", time: { created: T0, updated: T0 + 20 } },
    ],
    onFileWrite: (write) => void writes.push(write),
    seed: {
      tabs: [],
      settings: { appearance: { tabLayout: "vertical" }, general: { sidebarOrganize: "sessions" } },
    },
  })

  await mount(page, "ses_t3_a")

  const transfer = await page.evaluateHandle(() => {
    const value = new DataTransfer()
    value.items.add(new File(["sidebar drop"], "dropped.txt", { type: "text/plain" }))

    return value
  })

  const beta = row(page, "Beta session")

  await beta.dispatchEvent("dragenter", { dataTransfer: transfer })
  await expect(beta).toHaveAttribute("data-file-drop-target", "")
  await beta.dispatchEvent("dragover", { dataTransfer: transfer })
  await beta.dispatchEvent("drop", { dataTransfer: transfer })

  await expect(page.getByRole("heading", { name: "Beta session", level: 1 })).toBeVisible()
  await expect(page.locator('[data-component="composer-attachments"]')).toContainText("dropped.txt")
  await expect
    .poll(() => writes)
    .toEqual([
      expect.objectContaining({
        path: expect.stringMatching(/\/uploads\/[0-9a-f-]{36}\/dropped\.txt$/),
        directory: "C:/OpenCode/T3Drop",
        body: "sidebar drop",
      }),
    ])
})

test("drags rows between Pinned, Active, Settled and Snoozed", async ({ page }) => {
  const workspace = await mockWorkspace(page, {
    name: "T3CrossDrag",
    sessions: [
      { id: "ses_t3_a", title: "Alpha session", time: { created: T0, updated: T0 + 10 } },
      { id: "ses_t3_b", title: "Beta session", time: { created: T0, updated: T0 + 20 } },
      { id: "ses_t3_c", title: "Gamma session", time: { created: T0, updated: T0 + 30 } },
    ],
    seed: {
      tabs: [],
      settings: { appearance: { tabLayout: "vertical" }, general: { sidebarOrganize: "sessions" } },
    },
  })

  await mount(page, "ses_t3_a")
  const beta = row(page, "Beta session")
  const alpha = row(page, "Alpha session")
  const gamma = row(page, "Gamma session")
  const settled = sidebar(page).locator('[data-shelf="settled"]')
  const snoozed = sidebar(page).locator('[data-shelf="snoozed"]')

  // Pinned -> Active unpins.
  await beta.hover()
  await beta.getByRole("button", { name: "Pin", exact: true }).click()
  await expect(beta).toHaveAttribute("data-section", "pinned")
  await drag(page, beta, alpha)
  await expect(beta).toHaveAttribute("data-section", "active")

  // Active -> Pinned pins at the target.
  await beta.hover()
  await beta.getByRole("button", { name: "Pin", exact: true }).click()
  await expect(beta).toHaveAttribute("data-section", "pinned")
  await drag(page, gamma, beta)
  await expect(gamma).toHaveAttribute("data-section", "pinned")

  // Pinned -> Settled uses the native archive.
  await drag(page, gamma, settled)
  await expect(gamma).toHaveCount(0)
  await expect(settled.getByRole("button", { name: /Settled/ })).toContainText("1")
  await settled.getByRole("button", { name: /Settled/ }).click()
  await expect(gamma).toHaveAttribute("data-section", "settled")

  // Settled -> Active un-settles.
  await drag(page, gamma, alpha)
  await expect(gamma).toHaveAttribute("data-section", "active")

  // Snoozed -> Active wakes.
  await gamma.hover()
  await gamma.getByRole("button", { name: "Snooze", exact: true }).click()
  await page.getByRole("menuitem", { name: "In 1 hour" }).click()
  await expect(snoozed.getByRole("button", { name: /Snoozed/ })).toContainText("1")
  await snoozed.getByRole("button", { name: /Snoozed/ }).click()
  await expect(gamma).toHaveAttribute("data-section", "snoozed")
  await drag(page, gamma, alpha)
  await expect(gamma).toHaveAttribute("data-section", "active")

  // A drop onto Pinned wakes a snoozed row instead of leaving it hidden in Snoozed. Beta stayed pinned above.
  await expect(beta).toHaveAttribute("data-section", "pinned")
  await gamma.hover()
  await gamma.getByRole("button", { name: "Snooze", exact: true }).click()
  await page.getByRole("menuitem", { name: "In 1 hour" }).click()
  await expect(gamma).toHaveAttribute("data-section", "snoozed")
  await drag(page, gamma, beta)
  await expect(gamma).toHaveAttribute("data-section", "pinned")

  // And a settled row un-settles on the same drop before it is pinned.
  await gamma.hover()
  await gamma.getByRole("button", { name: "Session actions" }).click()
  await page.getByRole("menuitem", { name: "Settle", exact: true }).click()
  await expect(gamma).toHaveAttribute("data-section", "settled")

  // SAFETY: the mock session stores OpenCode's `time` object plus the optional archive marker this test sets.
  const gammaArchived = () =>
    (workspace.sessions.find((item) => item.id === "ses_t3_c")?.time as { archived?: number } | undefined)?.archived

  const unarchived = archiveSettled(page, "ses_t3_c")
  await drag(page, gamma, beta)
  await expect(gamma).toHaveAttribute("data-section", "pinned")

  // The archive answer must keep the drop's Pinned placement, not replay the arrangement captured before the pin.
  await unarchived
  await expect.poll(gammaArchived).toBeUndefined()
  await expect(gamma).toHaveAttribute("data-section", "pinned")
})

test("a pending approval cannot be snoozed from hover or the row menu", async ({ page }) => {
  await mockWorkspace(page, {
    name: "T3ApprovalSnooze",
    sessions: [{ id: "ses_t3_approval", title: "Approval session", time: { created: T0, updated: T0 } }],
    sessionPermissions: {
      ses_t3_approval: [
        {
          id: "permission_t3_approval",
          sessionID: "ses_t3_approval",
          action: "shell",
          resources: ["rm -rf build"],
          metadata: {},
          save: [],
        },
      ],
    },
    seed: {
      tabs: [],
      settings: { appearance: { tabLayout: "vertical" }, general: { sidebarOrganize: "sessions" } },
    },
  })

  await mount(page, "ses_t3_approval")
  const approval = row(page, "Approval session")
  await expect(approval).toHaveAttribute("data-status", "approval")

  await approval.hover()
  await expect(approval.getByRole("button", { name: "Snooze", exact: true })).toHaveCount(0)
  await approval.getByRole("button", { name: "Session actions" }).click()
  await expect(page.getByRole("menuitem", { name: "Snooze", exact: true })).toHaveAttribute("aria-disabled", "true")
  await page.keyboard.press("Escape")

  // The bulk triage menu also refuses to snooze a selected pending approval.
  await approval.click({ modifiers: ["Alt"] })
  await expect(
    sidebar(page).locator('[data-component="t3-selection-bar"]').getByRole("button", { name: "Snooze" }),
  ).toBeDisabled()
})

test("Ctrl-click settles and un-settles a row without navigating or selecting", async ({ page }) => {
  const workspace = await mockWorkspace(page, {
    name: "T3CtrlSettle",
    sessions: [
      { id: "ses_t3_a", title: "Alpha session", time: { created: T0, updated: T0 + 10 } },
      { id: "ses_t3_b", title: "Beta session", time: { created: T0, updated: T0 + 20 } },
      { id: "ses_t3_c", title: "Gamma session", time: { created: T0, updated: T0 + 30 } },
    ],
    seed: {
      tabs: [],
      settings: { appearance: { tabLayout: "vertical" }, general: { sidebarOrganize: "sessions" } },
      storage: { "opencode.global.dat:sidebar.t3": { workingShelf: false } },
    },
  })

  await mount(page, "ses_t3_a")
  const settled = sidebar(page).locator('[data-shelf="settled"]')
  const bar = sidebar(page).locator('[data-component="t3-selection-bar"]')
  const active = sidebar(page).locator('[data-t3-row][data-section="active"]')

  // SAFETY: the archive handler mutates this fixture's optional `time.archived`; no other shape is read here.
  const betaTime = () =>
    workspace.sessions.find((session) => session.id === "ses_t3_b")?.time as { archived?: number } | undefined

  // Ctrl-click uses the native archive operation, then the row leaves Active for Settled.
  const settling = archiveSettled(page, "ses_t3_b")
  await row(page, "Beta session").click({ modifiers: ["Control"] })
  await settling

  await expect(row(page, "Beta session")).toHaveCount(0)
  await expect(settled.getByRole("button", { name: /Settled/ })).toContainText("1")
  await expect.poll(() => betaTime()?.archived).toEqual(expect.any(Number))
  // The gesture is a Settle toggle, not a navigation or a selection click.
  await expect(page.getByRole("heading", { name: "Alpha session", level: 1 })).toBeVisible()
  await expect(bar).toHaveCount(0)

  // Ctrl-clicking the Settled row reverses it into Active, above the newer rows it was settled between.
  await settled.getByRole("button", { name: /Settled/ }).click()
  await expect(row(page, "Beta session")).toHaveAttribute("data-section", "settled")

  const unsettled = archiveSettled(page, "ses_t3_b")
  await row(page, "Beta session").click({ modifiers: ["Control"] })
  await unsettled

  await expect(row(page, "Beta session")).toHaveAttribute("data-section", "active")
  await expect.poll(() => betaTime()?.archived).toBeUndefined()
  await expect(page.getByRole("heading", { name: "Alpha session", level: 1 })).toBeVisible()
  await expect(active.first()).toContainText("Beta session")
})

test("Alt-click and shift range build a bulk triage selection", async ({ page }) => {
  await mockWorkspace(page, {
    name: "T3Bulk",
    sessions: [
      { id: "ses_t3_a", title: "Alpha session", time: { created: T0, updated: T0 + 10 } },
      { id: "ses_t3_b", title: "Beta session", time: { created: T0, updated: T0 + 20 } },
      { id: "ses_t3_c", title: "Gamma session", time: { created: T0, updated: T0 + 30 } },
    ],
    seed: {
      tabs: [],
      settings: { appearance: { tabLayout: "vertical" }, general: { sidebarOrganize: "sessions" } },
    },
  })

  await mount(page, "ses_t3_a")
  const rows = sidebar(page).locator("[data-t3-row]")
  const bar = sidebar(page).locator('[data-component="t3-selection-bar"]')
  const settled = sidebar(page).locator('[data-shelf="settled"]')

  // Alt-clicking a second row also selects the open row, then the Shift range adds the third.
  await row(page, "Beta session").click({ modifiers: ["Alt"] })
  await row(page, "Gamma session").click({ modifiers: ["Shift"] })
  await expect(bar).toContainText("3 selected")
  await expect(rows.first()).toHaveAttribute("data-selected", "")

  await bar.getByRole("button", { name: "Settle", exact: true }).click()
  await expect(settled.getByRole("button", { name: /Settled/ })).toContainText("3")
  await settled.getByRole("button", { name: /Settled/ }).click()
  await expect(sidebar(page).locator('[data-t3-row][data-section="settled"]')).toHaveCount(3)

  await page
    .locator('[data-testid^="toast-v2"]')
    .filter({ hasText: "Settled" })
    .getByRole("button", { name: "Undo" })
    .click()
  await expect(sidebar(page).locator('[data-t3-row][data-section="active"]')).toHaveCount(3)
})

test("the row menu filters by its real project and the scope survives a reload", async ({ page }) => {
  const alphaProject = project({ id: "proj_alpha", directory: "C:/OpenCode/Alpha", name: "Alpha Project" })
  const betaProject = project({ id: "proj_beta", directory: "C:/OpenCode/Beta", name: "Beta Project" })

  await mockWorkspace(page, {
    name: "T3RowScope",
    projects: [alphaProject, betaProject],
    sessions: [
      {
        id: "ses_t3_alpha",
        title: "Alpha scoped session",
        projectID: "proj_alpha",
        directory: "C:/OpenCode/Alpha",
        time: { created: T0, updated: T0 + 10 },
      },
      {
        id: "ses_t3_beta",
        title: "Beta scoped session",
        projectID: "proj_beta",
        directory: "C:/OpenCode/Beta",
        time: { created: T0, updated: T0 + 20 },
      },
    ],
    seed: {
      tabs: [],
      settings: { appearance: { tabLayout: "vertical" }, general: { sidebarOrganize: "sessions" } },
    },
  })

  await mount(page, "ses_t3_alpha")
  await row(page, "Beta scoped session").hover()
  await row(page, "Beta scoped session").getByRole("button", { name: "Session actions" }).click()
  await page.getByRole("menuitem", { name: "Filter by Beta Project", exact: true }).click()

  await expect(row(page, "Beta scoped session")).toBeVisible()
  await expect(row(page, "Alpha scoped session")).toHaveCount(0)
  await expect(sidebar(page).locator('[data-action="t3-project-scope"]')).toContainText("Beta Project")
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("opencode.global.dat:sidebar.t3") ?? ""))
    .toContain("proj_beta")

  await page.reload()
  await expect(sidebar(page)).toBeVisible()
  await expect(row(page, "Beta scoped session")).toBeVisible()
  await expect(row(page, "Alpha scoped session")).toHaveCount(0)
  await expect(sidebar(page).locator('[data-action="t3-project-scope"]')).toContainText("Beta Project")

  await row(page, "Beta scoped session").hover()
  await row(page, "Beta scoped session").getByRole("button", { name: "Session actions" }).click()
  await page.getByRole("menuitem", { name: "Show all projects", exact: true }).click()
  await expect(row(page, "Alpha scoped session")).toBeVisible()
  await expect(row(page, "Beta scoped session")).toBeVisible()
})

test("a project scope asks the server for that project, not just the loaded page", async ({ page }) => {
  const alphaProject = project({ id: "proj_alpha", directory: "C:/OpenCode/Alpha", name: "Alpha Project" })
  const betaProject = project({ id: "proj_beta", directory: "C:/OpenCode/Beta", name: "Beta Project" })
  const listRequests: URL[] = []
  page.on("request", (request) => {
    const url = new URL(request.url())

    if (url.pathname === "/api/session" && request.method() === "GET") listRequests.push(url)
  })

  const alphaSessions = Array.from({ length: 50 }, (_, index) => ({
    id: `ses_t3_alpha_${index}`,
    title: `Alpha scoped ${index}`,
    projectID: "proj_alpha",
    directory: "C:/OpenCode/Alpha",
    time: { created: T0 + index, updated: T0 + index },
  }))

  await mockWorkspace(page, {
    name: "T3ProjectQuery",
    projects: [alphaProject, betaProject],
    sessions: [
      {
        id: "ses_t3_beta_old",
        title: "Beta old session",
        projectID: "proj_beta",
        directory: "C:/OpenCode/Beta",
        time: { created: T0 - 1000, updated: T0 - 1000 },
      },
      ...alphaSessions,
    ],
    seed: {
      tabs: [],
      settings: { appearance: { tabLayout: "vertical" }, general: { sidebarOrganize: "sessions" } },
    },
  })

  await mount(page, "ses_t3_alpha_49")
  await expect(row(page, "Beta old session")).toHaveCount(0)

  await sidebar(page).locator('[data-action="t3-project-scope"]').click()
  await page.getByRole("menuitemcheckbox", { name: "Beta Project", exact: true }).click()

  await expect(row(page, "Beta old session")).toBeVisible()
  await expect.poll(() => listRequests.some((url) => url.searchParams.get("project") === "proj_beta")).toBe(true)
  await expect(sidebar(page).locator("[data-t3-row]")).toHaveCount(1)
})

test("bulk pin, unpin and un-settle act on the selected sections", async ({ page }) => {
  await mockWorkspace(page, {
    name: "T3BulkSections",
    sessions: [
      { id: "ses_t3_a", title: "Alpha session", time: { created: T0, updated: T0 + 10 } },
      { id: "ses_t3_b", title: "Beta session", time: { created: T0, updated: T0 + 20 } },
      { id: "ses_t3_c", title: "Gamma session", time: { created: T0, updated: T0 + 30 } },
    ],
    seed: {
      tabs: [],
      settings: { appearance: { tabLayout: "vertical" }, general: { sidebarOrganize: "sessions" } },
    },
  })

  await mount(page, "ses_t3_a")
  const bar = sidebar(page).locator('[data-component="t3-selection-bar"]')
  const settled = sidebar(page).locator('[data-shelf="settled"]')

  // Alt-clicking Beta adds the open Alpha row; Pin applies to both, and the bar offers Unpin afterwards.
  await row(page, "Beta session").click({ modifiers: ["Alt"] })
  await expect(bar).toContainText("2 selected")
  await bar.getByRole("button", { name: "Pin", exact: true }).click()
  await expect(sidebar(page).locator('[data-t3-row][data-section="pinned"]')).toHaveCount(2)

  await row(page, "Beta session").click({ modifiers: ["Alt"] })
  await expect(bar).toContainText("2 selected")
  await bar.getByRole("button", { name: "Unpin", exact: true }).click()
  await expect(sidebar(page).locator('[data-t3-row][data-section="pinned"]')).toHaveCount(0)

  await row(page, "Beta session").click({ modifiers: ["Alt"] })
  await row(page, "Gamma session").click({ modifiers: ["Shift"] })
  await bar.getByRole("button", { name: "Settle", exact: true }).click()
  await expect(settled.getByRole("button", { name: /Settled/ })).toContainText("3")
  await settled.getByRole("button", { name: /Settled/ }).click()

  // The same range in Settled offers the native un-archive as a bulk action.
  await row(page, "Alpha session").click({ modifiers: ["Alt"] })
  await row(page, "Gamma session").click({ modifiers: ["Shift"] })
  await expect(bar).toContainText("3 selected")
  await bar.getByRole("button", { name: "Un-settle", exact: true }).click()
  await expect(sidebar(page).locator('[data-t3-row][data-section="active"]')).toHaveCount(3)
})

test("pointer selection sweeps and an action sweep settle the same range", async ({ page }) => {
  const updates: string[] = []
  page.on("request", (request) => {
    const url = new URL(request.url())

    if (request.method() === "PATCH" && /^\/api\/session\/ses_t3_[abc]$/.test(url.pathname)) updates.push(url.pathname)
  })

  await mockWorkspace(page, {
    name: "T3Sweeps",
    sessions: [
      { id: "ses_t3_a", title: "Alpha session", time: { created: T0, updated: T0 + 10 } },
      { id: "ses_t3_b", title: "Beta session", time: { created: T0, updated: T0 + 20 } },
      { id: "ses_t3_c", title: "Gamma session", time: { created: T0, updated: T0 + 30 } },
    ],
    seed: {
      tabs: [],
      settings: { appearance: { tabLayout: "vertical" }, general: { sidebarOrganize: "sessions" } },
    },
  })

  await mount(page, "ses_t3_a")
  const alpha = row(page, "Alpha session")
  const beta = row(page, "Beta session")
  const gamma = row(page, "Gamma session")
  const bar = sidebar(page).locator('[data-component="t3-selection-bar"]')
  const settled = sidebar(page).locator('[data-shelf="settled"]')

  // Shift + vertical sweep selects the range under the pointer.
  const alphaBox = await alpha.boundingBox()
  const gammaBox = await gamma.boundingBox()

  if (!alphaBox || !gammaBox) throw new Error("Rows are not measurable")

  const x = alphaBox.x + 60
  const fromY = alphaBox.y + alphaBox.height / 2
  const toY = gammaBox.y + gammaBox.height / 2

  await page.keyboard.down("Shift")
  await page.mouse.move(x, fromY)
  await page.mouse.down()

  for (let step = 1; step <= 12; step += 1) await page.mouse.move(x, fromY + (toY - fromY) * (step / 12))

  await page.mouse.up()
  await page.keyboard.up("Shift")
  await expect(bar).toContainText("3 selected")

  // A plain click still navigates and clears the selection.
  await beta.click()
  await expect(page.getByRole("heading", { name: "Beta session", level: 1 })).toBeVisible()
  await expect(bar).toHaveCount(0)

  // Dragging the row's Settle action down the same range applies the action once per row.
  await alpha.hover()
  const settle = alpha.getByRole("button", { name: "Settle", exact: true })
  const settleBox = await settle.boundingBox()
  const sweepGammaBox = await gamma.boundingBox()

  if (!settleBox || !sweepGammaBox) throw new Error("Sweep endpoints are not measurable")

  const sweepX = settleBox.x + settleBox.width / 2
  const sweepFromY = settleBox.y + settleBox.height / 2
  const sweepToY = sweepGammaBox.y + sweepGammaBox.height / 2

  await page.mouse.move(sweepX, sweepFromY)
  await page.mouse.down()

  for (let step = 1; step <= 12; step += 1)
    await page.mouse.move(sweepX, sweepFromY + (sweepToY - sweepFromY) * (step / 12))

  await page.mouse.up()
  await expect(settled.getByRole("button", { name: /Settled/ })).toContainText("3")
  await expect.poll(() => updates).toHaveLength(3)

  await settled.getByRole("button", { name: /Settled/ }).click()
  await expect(sidebar(page).locator('[data-t3-row][data-section="settled"]')).toHaveCount(3)
  await page
    .locator('[data-testid^="toast-v2"]')
    .filter({ hasText: "Settled" })
    .getByRole("button", { name: "Undo", exact: true })
    .click()
  await expect(sidebar(page).locator('[data-t3-row][data-section="active"]')).toHaveCount(3)
})

test("the project scope picker filters the rail to one project", async ({ page }) => {
  const alphaProject = project({ id: "proj_alpha", directory: "C:/OpenCode/Alpha", name: "Alpha Project" })
  const betaProject = project({ id: "proj_beta", directory: "C:/OpenCode/Beta", name: "Beta Project" })

  await mockWorkspace(page, {
    name: "T3Scope",
    projects: [alphaProject, betaProject],
    sessions: [
      {
        id: "ses_t3_alpha",
        title: "Alpha scoped session",
        projectID: "proj_alpha",
        directory: "C:/OpenCode/Alpha",
        time: { created: T0, updated: T0 + 10 },
      },
      {
        id: "ses_t3_beta",
        title: "Beta scoped session",
        projectID: "proj_beta",
        directory: "C:/OpenCode/Beta",
        time: { created: T0, updated: T0 + 20 },
      },
    ],
    seed: {
      tabs: [],
      settings: { appearance: { tabLayout: "vertical" }, general: { sidebarOrganize: "sessions" } },
    },
  })

  await mount(page, "ses_t3_alpha")
  const rows = sidebar(page).locator("[data-t3-row]")
  await expect(rows).toHaveCount(2)

  await sidebar(page).locator('[data-action="t3-project-scope"]').click()
  await page.getByRole("menuitemcheckbox", { name: "Beta Project", exact: true }).click()

  await expect(row(page, "Beta scoped session")).toBeVisible()
  await expect(row(page, "Alpha scoped session")).toHaveCount(0)
  await expect(sidebar(page).locator('[data-action="t3-project-scope"]')).toContainText("Beta Project")
})

test("docks Snoozed, Working and Settled under a long Recents list", async ({ page }) => {
  const sessions = Array.from({ length: 30 }, (_, index) => ({
    id: `ses_t3_dock_${index}`,
    title: `Dock session ${index}`,
    time: { created: T0 + index * 10, updated: T0 + index * 10 },
  }))

  await mockWorkspace(page, {
    name: "T3DockOrder",
    sessions: [
      ...sessions,
      { id: "ses_t3_dock_work", title: "Dock working", time: { created: T0 + 1_000, updated: T0 + 1_000 } },
      {
        id: "ses_t3_dock_settled",
        title: "Dock settled",
        time: { created: T0 - 1_000, updated: T0 - 1_000, archived: T0 + 500 },
      },
    ],
    sessionStatus: { ses_t3_dock_work: { type: "running" } },
    seed: { ...layoutStorage },
  })

  await mount(page, "ses_t3_dock_0")

  const dock = sidebar(page).locator("[data-t3-shelf-dock]")
  const recents = sidebar(page).locator("[data-scrollable]").first()
  const rows = sidebar(page).locator("[data-t3-row]")

  // The shelves stay in their dock below Recents, never at the far end of the Recents scroll content.
  await expect(dock).toBeVisible()
  await expect(shelfToggle(page, "working")).toBeInViewport()
  await expect(shelfToggle(page, "settled")).toBeInViewport()
  await expect(rows.last()).not.toBeInViewport()
  expect(await dock.evaluate((element) => !!element.closest("[data-scrollable]"))).toBe(false)

  // Snoozing one row docks Snoozed above Working, and Working stays immediately above Settled.
  await row(page, "Dock session 29").hover()
  await row(page, "Dock session 29").getByRole("button", { name: "Snooze", exact: true }).click()
  await page.getByRole("menuitem", { name: "In 1 hour" }).click()
  await expect(shelf(page, "snoozed")).toHaveCount(1)
  await expect(shelfToggle(page, "snoozed")).toContainText("1")

  const recentsBox = await box(recents)
  const dockBox = await box(dock)
  const snoozedBox = await box(shelf(page, "snoozed"))
  const workingBox = await box(shelf(page, "working"))
  const settledBox = await box(shelf(page, "settled"))

  expect(dockBox.y).toBeGreaterThanOrEqual(recentsBox.y + recentsBox.height - 1)
  expect(snoozedBox.y).toBeLessThan(workingBox.y)
  expect(workingBox.y + workingBox.height).toBeLessThanOrEqual(settledBox.y)
  expect(settledBox.y - (workingBox.y + workingBox.height)).toBeLessThanOrEqual(4)

  // Scrolling the long Recents list never moves the dock.
  await recents.evaluate((element) => element.scrollTo({ top: element.scrollHeight }))
  await expect(shelfToggle(page, "working")).toBeInViewport()
  await expect(shelfToggle(page, "settled")).toBeInViewport()
  expect((await box(shelf(page, "working"))).y).toBe(workingBox.y)
})

test("expands a bottom shelf upward, capped at half the rail with its own scroll", async ({ page }) => {
  const working = Array.from({ length: 24 }, (_, index) => ({
    id: `ses_t3_cap_work_${index}`,
    title: `Capped working ${index}`,
    time: { created: T0 + 100 + index, updated: T0 + 100 + index },
  }))

  await mockWorkspace(page, {
    name: "T3DockCap",
    sessions: [
      ...Array.from({ length: 8 }, (_, index) => ({
        id: `ses_t3_cap_active_${index}`,
        title: `Capped active ${index}`,
        time: { created: T0 + index, updated: T0 + index },
      })),
      ...working,
      {
        id: "ses_t3_cap_settled",
        title: "Capped settled",
        time: { created: T0 - 100, updated: T0 - 100, archived: T0 + 10 },
      },
    ],
    sessionStatus: Object.fromEntries(working.map((item) => [item.id, { type: "running" }])),
    seed: { ...layoutStorage },
  })

  await mount(page, "ses_t3_cap_active_7")

  const rail = sidebar(page)
  const dock = rail.locator("[data-t3-shelf-dock]")
  const body = shelfBody(page, "working")
  const firstWorkingRow = rail.locator('[data-t3-row][data-section="working"]').first()

  await shelfToggle(page, "working").click()
  await expect(shelfToggle(page, "working")).toHaveAttribute("aria-expanded", "true")
  await expect(firstWorkingRow).toBeVisible()

  // The list grows upward above its header, scrolls inside its own share, and leaves Recents on screen.
  const headerBox = await box(shelf(page, "working"))
  const firstRowBox = await box(firstWorkingRow)
  expect(firstRowBox.y + firstRowBox.height).toBeLessThanOrEqual(headerBox.y)

  const assertCapped = async () => {
    await expect(shelfToggle(page, "working")).toBeInViewport()
    await expect(shelfToggle(page, "settled")).toBeInViewport()
    await expect(rail.locator('[data-t3-row][data-section="active"]').first()).toBeInViewport()

    const railBox = await box(rail)
    const dockBox = await box(dock)

    const bodyState = await body.evaluate((element) => ({
      scrollable: element.scrollHeight > element.clientHeight + 1,
      height: element.clientHeight,
    }))

    expect(dockBox.height).toBeLessThanOrEqual(railBox.height / 2 + 1)
    expect(bodyState.height).toBeGreaterThan(0)
    expect(bodyState.scrollable).toBe(true)
  }

  await assertCapped()

  // A short viewport keeps the same cap and internal scroll instead of covering Recents.
  await page.setViewportSize({ width: 1440, height: 560 })
  await assertCapped()

  // With both shelves open, Working still sits immediately above Settled.
  await shelfToggle(page, "settled").click()
  await expect(shelfToggle(page, "settled")).toHaveAttribute("aria-expanded", "true")
  await expect(rail.locator('[data-t3-row][data-section="settled"]').first()).toBeVisible()

  const workingSectionBox = await box(rail.locator('[data-shelf-section="working"]'))
  const settledSectionBox = await box(rail.locator('[data-shelf-section="settled"]'))
  expect(workingSectionBox.y + workingSectionBox.height).toBeLessThanOrEqual(settledSectionBox.y + 2)
  await assertCapped()

  await shelfToggle(page, "working").click()
  await expect(shelfToggle(page, "working")).toHaveAttribute("aria-expanded", "false")
  expect((await box(rail.locator('[data-shelf-section="working"]'))).y).toBeLessThan(
    (await box(rail.locator('[data-shelf-section="settled"]'))).y,
  )
})

test("keeps the collapsed Working count accurate across navigation and transitions", async ({ page }) => {
  const workspace = await mockWorkspace(page, {
    name: "T3WorkingBadge",
    sessions: [
      ...Array.from({ length: 24 }, (_, index) => ({
        id: `ses_t3_badge_${index}`,
        title: `Badge session ${index}`,
        time: { created: T0 + index, updated: T0 + index },
      })),
      { id: "ses_t3_badge_one", title: "Badge working one", time: { created: T0 + 100, updated: T0 + 100 } },
      { id: "ses_t3_badge_two", title: "Badge working two", time: { created: T0 + 101, updated: T0 + 101 } },
      { id: "ses_t3_badge_three", title: "Badge working three", time: { created: T0 + 102, updated: T0 + 102 } },
    ],
    sessionStatus: {
      ses_t3_badge_one: { type: "running" },
      ses_t3_badge_two: { type: "running" },
      ses_t3_badge_three: { type: "running" },
    },
    seed: { ...layoutStorage },
  })

  await mount(page, "ses_t3_badge_0")

  const toggle = shelfToggle(page, "working")

  // The count is on screen while the shelf is collapsed, below a Recents list taller than the rail.
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  await expect(toggle).toBeInViewport()
  await expect(toggle).toHaveText(/Working\s*3$/)

  // Navigation does not change the count.
  await toggle.click()
  await row(page, "Badge working one").click()
  await expect(page.getByRole("heading", { name: "Badge working one", level: 1 })).toBeVisible()
  await expect(toggle).toHaveText(/Working\s*3$/)

  // A run that ends leaves Working after its exit grace, and the count follows.
  await workspace.push([
    {
      id: "evt_t3_badge_idle",
      created: T0 + 500,
      type: "session.execution.succeeded",
      location: { directory: workspace.directory },
      durable: { aggregateID: "ses_t3_badge_two", seq: 1, version: 1 },
      data: { sessionID: "ses_t3_badge_two" },
    } satisfies Extract<OpenCodeEvent, { type: "session.execution.succeeded" }>,
  ])
  await expect(toggle).toHaveText(/Working\s*2$/)

  // Settling a working row drops it from the count at once, and un-settling returns it.
  await row(page, "Badge working three").click({ modifiers: ["Control"] })
  await expect(toggle).toHaveText(/Working\s*1$/)
  await expect(toggle).toBeInViewport()

  await shelfToggle(page, "settled").click()
  await row(page, "Badge working three").click({ modifiers: ["Control"] })
  await expect(toggle).toHaveText(/Working\s*2$/)
})

test("drags Recents top to bottom while Working is visible, and keeps the order after reload", async ({ page }) => {
  await mockWorkspace(page, {
    name: "T3RecentsOrder",
    sessions: [
      { id: "ses_t3_order_a", title: "Order alpha", time: { created: T0 + 10, updated: T0 + 10 } },
      { id: "ses_t3_order_b", title: "Order beta", time: { created: T0 + 20, updated: T0 + 20 } },
      { id: "ses_t3_order_c", title: "Order gamma", time: { created: T0 + 30, updated: T0 + 30 } },
      { id: "ses_t3_order_d", title: "Order delta", time: { created: T0 + 40, updated: T0 + 40 } },
      { id: "ses_t3_order_work", title: "Order working", time: { created: T0 + 50, updated: T0 + 50 } },
    ],
    sessionStatus: { ses_t3_order_work: { type: "running" } },
    seed: { ...layoutStorage },
  })

  await mount(page, "ses_t3_order_a")

  const rows = sidebar(page).locator('[data-t3-row][data-section="active"]')
  const toggle = shelfToggle(page, "working")

  // Working is on, and unarranged Recents keep the implied newest-first order.
  await expect(toggle).toHaveText(/Working\s*1$/)
  await expect(rows).toHaveText([/Order delta/, /Order gamma/, /Order beta/, /Order alpha/])

  // The current top row moves to the bottom; the old recency-only Active ignored this while Working was on.
  await drag(page, row(page, "Order delta"), row(page, "Order alpha"))
  await expect(rows).toHaveText([/Order gamma/, /Order beta/, /Order alpha/, /Order delta/])
  await expect
    .poll(() =>
      page.evaluate(() => {
        const value = JSON.parse(localStorage.getItem("opencode.global.dat:sidebar.t3") ?? "{}")

        return Object.keys(value.activeOrder ?? {}).filter((key) => key.endsWith("\u0000ses_t3_order_d")).length
      }),
    )
    .toBe(1)

  await page.reload()
  await expect(sidebar(page)).toBeVisible()
  await expect(toggle).toHaveText(/Working\s*1$/)
  await expect(rows).toHaveText([/Order gamma/, /Order beta/, /Order alpha/, /Order delta/])

  // A second drag keeps its position too, and the row menu still offers Move up/down with Working on.
  await drag(page, row(page, "Order gamma"), row(page, "Order beta"))
  await expect(rows).toHaveText([/Order beta/, /Order gamma/, /Order alpha/, /Order delta/])

  await row(page, "Order beta").hover()
  await row(page, "Order beta").getByRole("button", { name: "Session actions" }).click()
  await expect(page.getByRole("menuitem", { name: "Move down", exact: true })).toBeVisible()
  await page.getByRole("menuitem", { name: "Move down", exact: true }).click()
  await expect(rows).toHaveText([/Order gamma/, /Order beta/, /Order alpha/, /Order delta/])
})
