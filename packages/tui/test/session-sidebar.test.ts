import { describe, expect, test } from "bun:test"
import {
  DEFAULT_SHELVES,
  INDEFINITE_SNOOZE_UNTIL,
  SESSION_WORKING_EXIT_GRACE_MS,
  activeOrderKeyBetween,
  effectiveSnoozed,
  hasUnseenCompletion,
  moveActiveSessionOrder,
  observeSessionWorking,
  parseCustomSnooze,
  partitionSessionSidebar,
  sessionActiveOrderKey,
  sessionRaisedHand,
  sessionSidebarState,
  snoozePresets,
  snoozeWakeLabel,
  sortActiveSessionRows,
  visibleSectionRows,
  type SessionSidebarInput,
  type SessionSidebarMeta,
} from "../src/session-sidebar"

const NOW = Date.UTC(2026, 4, 14, 12, 0, 0)
const HOUR = 60 * 60 * 1000

function session(
  id: string,
  input: { created?: number; updated?: number; idle?: number; archived?: number; parentID?: string } = {},
): SessionSidebarInput {
  return {
    id,
    title: id,
    parentID: input.parentID,
    time: {
      created: input.created ?? NOW - 10 * HOUR,
      updated: input.updated ?? NOW - HOUR,
      idle: input.idle,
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
    activity: {
      status: input.status,
      approvals: input.approvals,
      questions: input.questions,
    },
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

describe("active order", () => {
  function rows() {
    return partitionSessionSidebar({
      sessions: [
        session("new", { created: NOW - 1000 }),
        session("middle", { created: NOW - 2000 }),
        session("old", { created: NOW - 3000 }),
      ],
      meta: () => ({}),
      activity: () => ({ status: "idle" }),
      pinned: [],
      now: NOW,
      workingShelf: false,
    }).active
  }

  test("unarranged sessions follow create time and ignore later activity", () => {
    const active = partitionSessionSidebar({
      sessions: [
        session("new", { created: NOW - 1000, updated: NOW - 5000 }),
        session("old", { created: NOW - 3000, updated: NOW }),
      ],
      meta: () => ({}),
      activity: () => ({ status: "idle" }),
      pinned: [],
      now: NOW,
      workingShelf: false,
    }).active
    expect(active.map((row) => row.session.id)).toEqual(["new", "old"])
  })

  test("a move writes one key between its new neighbours and survives a reload", () => {
    const move = moveActiveSessionOrder(rows(), "new", 1)
    expect(move).toBeDefined()
    expect(move!.orderKey.startsWith("0")).toBe(true)
    expect(activeOrderKeyBetween(sessionActiveOrderKey(rows()[1]!), sessionActiveOrderKey(rows()[2]!))!).toBe(
      move!.orderKey,
    )

    const saved = new Map([[move!.sessionID, move!.orderKey]])
    const reloaded = partitionSessionSidebar({
      sessions: [
        session("new", { created: NOW - 1000 }),
        session("middle", { created: NOW - 2000 }),
        session("old", { created: NOW - 3000 }),
      ],
      meta: (item) => ({ activeOrderKey: saved.get(item.id) }),
      activity: () => ({ status: "idle" }),
      pinned: [],
      now: NOW,
      workingShelf: false,
    }).active
    expect(reloaded.map((row) => row.session.id)).toEqual(["middle", "new", "old"])
  })

  test("new and reopened sessions stay above the saved order", () => {
    const saved = new Map([["old", activeOrderKeyBetween(null, null)!]])
    const active = partitionSessionSidebar({
      sessions: [
        session("new", { created: NOW }),
        session("old", { created: NOW - 10_000 }),
        session("middle", { created: NOW - 5000 }),
      ],
      meta: (item) => ({ activeOrderKey: saved.get(item.id) }),
      activity: () => ({ status: "idle" }),
      pinned: [],
      now: NOW,
      workingShelf: false,
    }).active
    expect(active.map((row) => row.session.id)).toEqual(["new", "middle", "old"])
  })

  test("an unsettled old session gets its Active anchor from the unsettle time", () => {
    const active = partitionSessionSidebar({
      sessions: [
        session("new", { created: NOW - 24 * HOUR }),
        session("reopened", { created: NOW - 30 * 24 * HOUR }),
        session("old", { created: NOW - 60 * 24 * HOUR }),
      ],
      meta: (item) => (item.id === "reopened" ? { unsettledAt: NOW - 1000 } : {}),
      activity: () => ({ status: "idle" }),
      pinned: [],
      now: NOW,
      workingShelf: false,
    }).active
    expect(active.map((row) => row.session.id)).toEqual(["reopened", "new", "old"])
  })

  test("a reopened session stays above the saved-order tier", () => {
    const active = partitionSessionSidebar({
      sessions: [
        session("reopened", { created: NOW - 30 * 24 * HOUR }),
        session("arranged", { created: NOW - 60 * 24 * HOUR }),
      ],
      meta: (item) =>
        item.id === "reopened" ? { unsettledAt: NOW - 1000 } : { activeOrderKey: activeOrderKeyBetween(null, null)! },
      activity: () => ({ status: "idle" }),
      pinned: [],
      now: NOW,
      workingShelf: false,
    }).active
    expect(active.map((row) => row.session.id)).toEqual(["reopened", "arranged"])
  })

  test("turning the Working section off returns working rows to ordered Active", () => {
    const sessions = [session("a", { created: NOW - 1000 }), session("b", { created: NOW - 2000 })]
    const enabled = partitionSessionSidebar({
      sessions,
      meta: () => ({}),
      activity: (item) => ({ status: item.id === "b" ? "running" : "idle" }),
      pinned: [],
      now: NOW,
      workingShelf: true,
    })
    expect(enabled.working.map((row) => row.session.id)).toEqual(["b"])
    const disabled = partitionSessionSidebar({
      sessions,
      meta: () => ({}),
      activity: (item) => ({ status: item.id === "b" ? "running" : "idle" }),
      pinned: [],
      now: NOW,
      workingShelf: false,
    })
    expect(disabled.working).toEqual([])
    expect(disabled.active.map((row) => row.session.id)).toEqual(["a", "b"])
  })

  test("sortActiveSessionRows is stable for equal keys", () => {
    const active = rows()
    expect(sortActiveSessionRows(active).map((row) => row.session.id)).toEqual(["new", "middle", "old"])
  })
})

describe("working shelf", () => {
  test("a stopped run keeps its row for the grace window, then records a return", () => {
    const previous = new Map()
    const started = observeSessionWorking({
      previous,
      observations: [{ id: "ses_a", working: true, actionable: false, excluded: false }],
      now: NOW,
    })
    expect(started.states.get("ses_a")).toEqual({ working: true, returnedAt: undefined })
    expect(started.nextDeadline).toBeUndefined()

    const stopping = observeSessionWorking({
      previous: started.states,
      observations: [{ id: "ses_a", working: false, actionable: false, excluded: false }],
      now: NOW + 100,
    })
    const deadline = NOW + 100 + SESSION_WORKING_EXIT_GRACE_MS
    expect(stopping.states.get("ses_a")).toEqual({ working: true, deadline, returnedAt: undefined })
    expect(stopping.nextDeadline).toBe(deadline)

    const stillHeld = observeSessionWorking({
      previous: stopping.states,
      observations: [{ id: "ses_a", working: false, actionable: false, excluded: false }],
      now: deadline - 1,
    })
    expect(stillHeld.states.get("ses_a")?.working).toBe(true)

    const returned = observeSessionWorking({
      previous: stillHeld.states,
      observations: [{ id: "ses_a", working: false, actionable: false, excluded: false }],
      now: deadline,
    })
    expect(returned.states.get("ses_a")).toEqual({ working: false, returnedAt: deadline })
    expect(returned.nextDeadline).toBeUndefined()
  })

  test("a failure or a request leaves Working at once", () => {
    const previous = observeSessionWorking({
      previous: new Map(),
      observations: [{ id: "ses_a", working: true, actionable: false, excluded: false }],
      now: NOW,
    }).states
    const stopped = observeSessionWorking({
      previous,
      observations: [{ id: "ses_a", working: false, actionable: true, excluded: false }],
      now: NOW + 100,
    })
    expect(stopped.states.get("ses_a")).toEqual({ working: false, returnedAt: NOW + 100 })
  })

  test("Active follows the latest return before the last update", () => {
    const sections = partitionSessionSidebar({
      sessions: [session("returned", { updated: NOW - 5000 }), session("recent", { updated: NOW - 1000 })],
      meta: () => ({}),
      activity: () => ({ status: "idle" }),
      pinned: [],
      now: NOW,
      returnedAt: (item) => (item.id === "returned" ? NOW : undefined),
    })
    expect(sections.active.map((row) => row.session.id)).toEqual(["returned", "recent"])
  })

  test("a working shelf disabled still keeps status working on Active rows", () => {
    const sections = partitionSessionSidebar({
      sessions: [session("working", { updated: NOW })],
      meta: () => ({}),
      activity: () => ({ status: "running" }),
      pinned: [],
      now: NOW,
      workingShelf: false,
    })
    expect(sections.active[0]?.state.status).toBe("working")
  })
})
