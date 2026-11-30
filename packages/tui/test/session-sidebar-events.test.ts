import { expect, test } from "bun:test"
import type { OpenCodeEvent } from "@opencode/client"
import { renderLocal } from "./fixture/local"
import { directory } from "./fixture/tui-client"
import { sessionSidebarState } from "../src/session-sidebar"

async function waitFor(check: () => boolean, timeout = 2000) {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > timeout) throw new Error("timed out waiting for condition")
    await Bun.sleep(10)
  }
}

test("a retrying run clears the previous failure and reads as Working", async () => {
  await using setup = await renderLocal()
  const sessionID = "ses_retry"
  const failure: OpenCodeEvent = {
    id: "evt_retry_failed",
    created: Date.now(),
    type: "session.execution.failed",
    durable: { aggregateID: sessionID, seq: 1, version: 1 },
    location: { directory },
    data: { sessionID, error: { type: "provider.content-filter", message: "Provider blocked the response" } },
  }
  setup.events.emit(failure)
  await waitFor(() => setup.local.session.meta(sessionID).failedAt !== undefined)

  const started: OpenCodeEvent = {
    id: "evt_retry_started",
    created: Date.now(),
    type: "session.execution.started",
    durable: { aggregateID: sessionID, seq: 2, version: 1 },
    location: { directory },
    data: { sessionID },
  }
  setup.events.emit(started)
  await waitFor(() => setup.local.session.meta(sessionID).failedAt === undefined)

  const state = sessionSidebarState({
    session: { id: sessionID, time: { created: 0, updated: 0 } },
    meta: setup.local.session.meta(sessionID),
    activity: { status: "running" },
    now: Date.now(),
  })
  expect(state.status).toBe("working")
})
