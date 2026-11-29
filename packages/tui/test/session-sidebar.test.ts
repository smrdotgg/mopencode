import { describe, expect, test } from "bun:test"
import {
  DEFAULT_SHELVES,
  INDEFINITE_SNOOZE_UNTIL,
  effectiveSnoozed,
  hasUnseenCompletion,
  parseCustomSnooze,
  partitionSessionSidebar,
  sessionRaisedHand,
  sessionSidebarState,
  snoozePresets,
  snoozeWakeLabel,
  visibleSectionRows,
  type SessionSidebarInput,
  type SessionSidebarMeta,
} from "../src/session-sidebar"

const NOW = Date.UTC(2026, 4, 14, 12, 0, 0)
const HOUR = 60 * 60 * 1000

function session(
  id: string,
  input: { updated?: number; archived?: number; parentID?: string } = {},
): SessionSidebarInput {
  return {
    id,
    title: id,
    parentID: input.parentID,
    time: {
      created: NOW - 10 * HOUR,
      updated: input.updated ?? NOW - HOUR,
      archived: input.archived,
    },
  }
}

function state(input: {
  session?: SessionSidebarInput
  meta?: SessionSidebarMeta
  status?: "idle" | "running" | "busy" | "retry"
  approvals?: number
  questions?: string[]
  now?: number
}) {
  return sessionSidebarState({
    session: input.session ?? session("ses_a"),
    meta: input.meta ?? {},
    activity: { status: input.status, approvals: input.approvals, questions: input.questions },
    now: input.now ?? NOW,
  })
}

describe("session sidebar status", () => {
  test("classifies a busy session as working", () => {
    expect(state({ status: "running" }).status).toBe("working")
    expect(state({ status: "busy" }).status).toBe("working")
    expect(state({ status: "retry" }).status).toBe("working")
    expect(state({ status: "idle" }).status).toBe("ready")
  })

  test("approvals and questions outrank working and done", () => {
    expect(state({ status: "busy", approvals: 1 }).status).toBe("approval")
    expect(state({ status: "busy", questions: ["que_1"] }).status).toBe("input")
  })

  test("a failure the user has not opened shows Failed until visited", () => {
    expect(state({ meta: { failedAt: NOW - 5000, visitedAt: NOW - 10_000 } }).status).toBe("failed")
    expect(state({ meta: { failedAt: NOW - 5000, visitedAt: NOW } }).status).toBe("ready")
  })
})

describe("unseen completion", () => {
  test("needs a recorded completion after the last visit", () => {
    expect(hasUnseenCompletion({})).toBe(false)
    expect(hasUnseenCompletion({ completedAt: NOW })).toBe(false)
    expect(hasUnseenCompletion({ completedAt: NOW, visitedAt: NOW - 1 })).toBe(true)
    expect(hasUnseenCompletion({ completedAt: NOW - 1, visitedAt: NOW })).toBe(false)
  })

  test("renders Done until the session is visited, matching T3's green completion badge", () => {
    expect(state({ meta: { completedAt: NOW, visitedAt: NOW - 1000 } }).status).toBe("done")
    expect(state({ meta: { completedAt: NOW, visitedAt: NOW } }).status).toBe("ready")
  })
})

describe("snooze", () => {
  test("a future snooze hides the session and a past one wakes it", () => {
    expect(effectiveSnoozed({ activity: {}, meta: { snoozedUntil: NOW + HOUR }, now: NOW })).toBe(true)
    expect(effectiveSnoozed({ activity: {}, meta: { snoozedUntil: NOW - 1 }, now: NOW })).toBe(false)
    expect(effectiveSnoozed({ activity: {}, meta: {}, now: NOW })).toBe(false)
  })

  test("a new question or approval wakes a snoozed session early", () => {
    const meta = { snoozedUntil: NOW + HOUR, snoozedAt: NOW - 1000, snoozedQuestions: ["que_old"] }
    expect(effectiveSnoozed({ activity: { questions: ["que_old"] }, meta, now: NOW })).toBe(true)
    expect(effectiveSnoozed({ activity: { questions: ["que_new"] }, meta, now: NOW })).toBe(false)
    expect(effectiveSnoozed({ activity: { approvals: 1 }, meta, now: NOW })).toBe(false)
  })

  test("a failure after snoozing raises a hand, an older one does not", () => {
    expect(sessionRaisedHand({ activity: {}, meta: { snoozedAt: NOW - 1000, failedAt: NOW - 2000 } })).toBe(false)
    expect(sessionRaisedHand({ activity: {}, meta: { snoozedAt: NOW - 1000, failedAt: NOW } })).toBe(true)
  })

  test("an expired snooze shows Woke until visited", () => {
    expect(state({ meta: { snoozedUntil: NOW - 1000, visitedAt: NOW - 2000 } }).status).toBe("woke")
    expect(state({ meta: { snoozedUntil: NOW - 1000, visitedAt: NOW } }).status).toBe("ready")
  })

  test("presets match T3 and are soonest-first with an indefinite tail", () => {
    const presets = snoozePresets(NOW, () => "time")
    expect(presets.map((preset) => preset.label)).toEqual([
      "In 1 hour",
      "In 3 hours",
      "This evening",
      "Tomorrow",
      "Next week",
      "Indefinitely",
    ])
    expect(presets.at(-1)?.until).toBe(INDEFINITE_SNOOZE_UNTIL)
    expect(snoozeWakeLabel(presets[0].until, NOW)).toBe("1h")
    expect(snoozeWakeLabel(INDEFINITE_SNOOZE_UNTIL, NOW)).toBe("∞")
    expect(snoozeWakeLabel(NOW - 1, NOW)).toBe("now")
  })

  test("custom snoozes accept durations and local timestamps but reject the past", () => {
    expect(parseCustomSnooze("90m", NOW)).toBe(NOW + 90 * 60_000)
    expect(parseCustomSnooze("2d", NOW)).toBe(NOW + 2 * 24 * HOUR)
    expect(parseCustomSnooze("2026-05-15 09:30", NOW)).toBe(new Date(2026, 4, 15, 9, 30, 0, 0).getTime())
    expect(parseCustomSnooze("2020-01-01 09:30", NOW)).toBeUndefined()
    expect(parseCustomSnooze("later", NOW)).toBeUndefined()
  })
})

describe("partition", () => {
  const sessions = [
    session("pinned-new", { updated: NOW - 2 * HOUR }),
    session("pinned-old", { updated: NOW - 5 * HOUR }),
    session("active", { updated: NOW - 3 * HOUR }),
    session("working", { updated: NOW - HOUR }),
    session("snoozed", { updated: NOW - 4 * HOUR }),
    session("archived", { updated: NOW - 6 * HOUR, archived: NOW - 30 * 60 * 1000 }),
    session("child", { parentID: "active" }),
  ]

  const meta = (item: SessionSidebarInput): SessionSidebarMeta => {
    if (item.id === "snoozed") return { snoozedUntil: NOW + 2 * HOUR }
    if (item.id === "active") return { completedAt: NOW, visitedAt: NOW - 1000 }
    return {}
  }

  const sections = partitionSessionSidebar({
    sessions,
    meta,
    activity: (item) => ({ status: item.id === "working" ? "busy" : "idle" }),
    pinned: ["pinned-old", "pinned-new"],
    now: NOW,
  })

  test("pinned rows keep their pin order and leave the other sections", () => {
    expect(sections.pinned.map((row) => row.session.id)).toEqual(["pinned-old", "pinned-new"])
    expect(sections.active.map((row) => row.session.id)).toEqual(["active"])
  })

  test("working, snoozed and settled sessions get their own sections", () => {
    expect(sections.working.map((row) => row.session.id)).toEqual(["working"])
    expect(sections.snoozed.map((row) => row.session.id)).toEqual(["snoozed"])
    expect(sections.settled.map((row) => row.session.id)).toEqual(["archived"])
  })

  test("sessions are root-only and active ordering is newest first", () => {
    const ids = Object.values(sections).flatMap((rows) => rows.map((row) => row.session.id))
    expect(ids).not.toContain("child")
    expect(sections.active[0]?.state.unread).toBe(true)
  })

  test("collapsed shelves keep only the route session visible", () => {
    expect(visibleSectionRows({ rows: sections.snoozed, expanded: false })).toEqual([])
    expect(
      visibleSectionRows({ rows: sections.snoozed, expanded: false, routeSessionID: "snoozed" }).map(
        (row) => row.session.id,
      ),
    ).toEqual(["snoozed"])
    expect(visibleSectionRows({ rows: sections.snoozed, expanded: true })).toHaveLength(1)
  })

  test("shelves start collapsed like T3", () => {
    expect(DEFAULT_SHELVES).toEqual({ working: false, snoozed: false, settled: false })
  })
})
