import { expect, test, type Page } from "@playwright/test"
import { SERVER, T0, sessionHref } from "../utils/app"
import { mockWorkspace } from "../utils/workspace"

// The permanent T3 session rail in the web/desktop sidebar. The suite mounts the real app on the Windows desktop
// platform fixture because that fixture is the only one that passes a server and a route without a live backend.
test.use({ viewport: { width: 1440, height: 900 } })

const sidebar = (page: Page) => page.locator('[data-component="t3-sidebar"]')

const row = (page: Page, title: string) => sidebar(page).locator("[data-t3-row]").filter({ hasText: title })

async function mount(page: Page, sessionID: string) {
  await page.goto(
    `/e2e/utils/windows-menu.html?${new URLSearchParams({
      server: SERVER,
      path: sessionHref(sessionID, "sidecar"),
    })}`,
  )
  await expect(sidebar(page)).toBeVisible()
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
  expect(
    (workspace.sessions.find((session) => session.id === "ses_t3_b")?.time as { archived?: number } | undefined)
      ?.archived,
  ).toBeDefined()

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
