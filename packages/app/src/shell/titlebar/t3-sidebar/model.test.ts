import { describe, expect, test } from "bun:test"
import {
  activeOrderKeyBetween,
  canSnooze,
  customSnoozeUntil,
  impliedActiveOrderKey,
  moveActiveOrder,
  observeWorking,
  partitionRows,
  rangeT3Selection,
  snoozePresets,
  snoozeWakeLabel,
  sortActiveRows,
  t3ModelLabel,
  t3RaisedHand,
  t3Row,
  t3RowState,
  t3Snoozed,
  t3SweepKeys,
  t3Woke,
  toggleT3Selection,
  visibleShelfRows,
  type T3Meta,
  type T3RowInput,
  type T3Status,
} from "./model"

const NOW = 1_700_000_000_000

function input(id: string, input: Partial<T3RowInput> = {}): T3RowInput {
  return {
    key: `server\u0000${id}`,
    id,
    created: NOW - 10_000,
    updated: NOW - 1_000,
    status: "ready",
    ...input,
  }
}

function row(id: string, meta: T3Meta = {}, options: Partial<T3RowInput> = {}) {
  return t3Row({ row: input(id, options), meta, now: NOW })
}

describe("snooze", () => {
  test("effective snooze is hidden until its wake time", () => {
    expect(t3Snoozed({ status: "ready", meta: { snoozedUntil: NOW + 60_000 }, now: NOW })).toBe(true)
    expect(t3Snoozed({ status: "ready", meta: { snoozedUntil: NOW - 1 }, now: NOW })).toBe(false)
    expect(t3Snoozed({ status: "ready", meta: {}, now: NOW })).toBe(false)
  })

  test("a new approval or failure ends a snooze early, but one that existed when snoozed does not", () => {
    expect(t3Snoozed({ status: "approval", meta: { snoozedUntil: NOW + 60_000 }, now: NOW })).toBe(false)
    expect(
      t3Snoozed({ status: "input", meta: { snoozedUntil: NOW + 60_000, snoozedQuestions: ["q1"] }, now: NOW }),
    ).toBe(false)
    expect(
      t3Snoozed({
        status: "input",
        meta: { snoozedUntil: NOW + 60_000, snoozedQuestions: ["q1"] },
        questions: ["q1"],
        now: NOW,
      }),
    ).toBe(true)
    expect(
      t3Snoozed({
        status: "failed",
        meta: { snoozedUntil: NOW + 60_000, snoozedFailed: true },
        now: NOW,
      }),
    ).toBe(true)
    expect(t3Snoozed({ status: "failed", meta: { snoozedUntil: NOW + 60_000, snoozedFailed: false }, now: NOW })).toBe(
      false,
    )
  })

  test("does not snooze a pending approval or a running turn, but allows a question", () => {
    expect(canSnooze("approval")).toBe(false)
    expect(canSnooze("working")).toBe(false)
    expect(canSnooze("input")).toBe(true)
    expect(canSnooze("ready")).toBe(true)
  })

  test("woke stays until the row is visited", () => {
    const meta = { snoozedUntil: NOW - 1, visitedAt: NOW - 10_000 }

    expect(t3Woke({ meta, now: NOW })).toBe(true)
    expect(t3Woke({ meta: { ...meta, visitedAt: NOW }, now: NOW })).toBe(false)
    expect(t3Woke({ meta: { wokeAt: NOW, visitedAt: NOW - 1 }, now: NOW })).toBe(true)
    expect(t3Woke({ meta: { wokeAt: NOW, visitedAt: NOW }, now: NOW })).toBe(false)
  })

  test("a wake outranks Done and Ready but not a request, working state or failure", () => {
    const meta = { snoozedUntil: NOW - 1, visitedAt: NOW - 10_000 }

    expect(t3RowState({ row: input("a", { status: "done" }), meta, now: NOW }).status).toBe("woke")
    expect(t3RowState({ row: input("a", { status: "approval" }), meta, now: NOW }).status).toBe("approval")
    expect(t3RowState({ row: input("a", { status: "working" }), meta, now: NOW }).status).toBe("working")
    expect(t3RowState({ row: input("a", { status: "failed" }), meta, now: NOW }).status).toBe("failed")
  })

  test("presets are soonest first, keep one row per minute, and end with indefinitely", () => {
    const presets = snoozePresets(NOW)

    expect(presets.at(-1)?.id).toBe("indefinite")
    expect(presets.every((preset, index) => index === 0 || preset.until >= presets[index - 1]!.until)).toBe(true)
    expect(new Set(presets.map((preset) => Math.floor(preset.until / 60_000))).size).toBe(presets.length)
  })

  test("wake labels collapse to minutes, hours, days and infinity", () => {
    expect(snoozeWakeLabel(NOW + 5 * 60_000, NOW)).toBe("5m")
    expect(snoozeWakeLabel(NOW + 2 * 60 * 60_000, NOW)).toBe("2h")
    expect(snoozeWakeLabel(NOW + 3 * 24 * 60 * 60_000, NOW)).toBe("3d")
    expect(snoozeWakeLabel(Date.UTC(9999, 11, 31, 23, 59, 59), NOW)).toBe("∞")
  })

  test("custom durations and local times reject the past and rolled-over dates", () => {
    expect(customSnoozeUntil({ mode: "duration", amount: "90", unit: "minutes" }, NOW)).toBe(NOW + 90 * 60_000)
    expect(customSnoozeUntil({ mode: "duration", amount: "0", unit: "hours" }, NOW)).toBeUndefined()
    expect(customSnoozeUntil({ mode: "date", date: "2020-01-01", time: "10:00" }, NOW)).toBeUndefined()
    expect(customSnoozeUntil({ mode: "date", date: "2024-02-30", time: "10:00" }, NOW)).toBeUndefined()
  })
})

describe("sections", () => {
  test("splits pinned, working, snoozed and settled before Active", () => {
    const rows = [
      row("pin"),
      row("work", {}, { status: "working" }),
      row("snooze", { snoozedUntil: NOW + 60_000 }),
      row("settled", {}, { archived: NOW - 500 }),
      row("active"),
    ]

    const sections = partitionRows({
      rows,
      pinned: (key) => key.endsWith("pin"),
      workingShelf: true,
      working: (value) => value.input.id === "work" || value.input.status === "working",
    })

    expect(sections.pinned.map((item) => item.input.id)).toEqual(["pin"])
    expect(sections.working.map((item) => item.input.id)).toEqual(["work"])
    expect(sections.snoozed.map((item) => item.input.id)).toEqual(["snooze"])
    expect(sections.settled.map((item) => item.input.id)).toEqual(["settled"])
    expect(sections.active.map((item) => item.input.id)).toEqual(["active"])
  })

  test("Pinned follows the saved pin order, not the source list", () => {
    const rows = [
      row("a", {}, { updated: NOW }),
      row("b", {}, { updated: NOW - 1 }),
      row("c", {}, { updated: NOW - 2 }),
    ]

    const order = new Map([
      ["b", 0],
      ["c", 1],
      ["a", 2],
    ])

    const sections = partitionRows({
      rows,
      pinned: () => true,
      pinnedIndex: (key) => order.get(key.split("\u0000")[1]!),
      workingShelf: true,
    })

    expect(sections.pinned.map((item) => item.input.id)).toEqual(["b", "c", "a"])
  })

  test("Active keeps the manual order while the Working shelf is on", () => {
    const rows = [
      row("a", { activeOrderKey: "m" }, { updated: NOW }),
      row("b", { activeOrderKey: "d" }, { updated: NOW - 9_000 }),
      row("c", { activeOrderKey: "p" }, { updated: NOW - 5_000 }),
      row("work", {}, { status: "working" }),
    ]

    const sections = partitionRows({
      rows,
      pinned: () => false,
      workingShelf: true,
      working: (value) => value.input.id === "work",
    })

    // Activity recency does not override a saved placement, even while Working is a separate shelf.
    expect(sections.active.map((item) => item.input.id)).toEqual(["b", "a", "c"])
    expect(sections.working.map((item) => item.input.id)).toEqual(["work"])
  })

  test("Working off keeps working rows in manually ordered Active", () => {
    const rows = [row("a", {}, { status: "working" }), row("b")]

    const sections = partitionRows({
      rows,
      pinned: () => false,
      workingShelf: false,
    })

    expect(sections.working).toEqual([])
    expect(sections.active.map((item) => item.input.id)).toEqual(["a", "b"])
  })

  test("working rows leave the shelf at once for a request or failure", () => {
    const previous = new Map([["a", { working: true }]])

    const observed = observeWorking({
      previous,
      observations: [{ key: "a", working: false, actionable: true, excluded: false }],
      now: NOW,
    })

    expect(observed.states.get("a")).toEqual({ working: false, returnedAt: NOW })
  })

  test("working rows keep a two-second grace, then return to the top of Active", () => {
    const previous = new Map([["a", { working: true }]])

    const first = observeWorking({
      previous,
      observations: [{ key: "a", working: false, actionable: false, excluded: false }],
      now: NOW,
    })

    expect(first.states.get("a")?.working).toBe(true)
    expect(first.states.get("a")?.deadline).toBe(NOW + 2_000)
    expect(first.nextDeadline).toBe(NOW + 2_000)

    const second = observeWorking({
      previous: first.states,
      observations: [{ key: "a", working: false, actionable: false, excluded: false }],
      now: NOW + 2_000,
    })

    expect(second.states.get("a")).toEqual({ working: false, returnedAt: NOW + 2_000 })
  })

  test("pinned and snoozed rows never use the working shelf", () => {
    const observed = observeWorking({
      previous: new Map(),
      observations: [
        { key: "pin", working: false, actionable: false, excluded: true },
        { key: "snooze", working: false, actionable: false, excluded: true },
      ],
      now: NOW,
    })

    expect(observed.states.get("pin")?.working).toBe(false)
    expect(observed.states.get("snooze")?.working).toBe(false)
  })
})

describe("manual order", () => {
  test("implied keys put newer anchors first", () => {
    expect(impliedActiveOrderKey(NOW) < impliedActiveOrderKey(NOW - 1_000)).toBe(true)
  })

  test("moving a row writes a key between its neighbours", () => {
    const rows = [
      row("a", { activeOrderKey: "b" }),
      row("b", { activeOrderKey: "d" }),
      row("c", { activeOrderKey: "f" }),
    ]

    const moved = moveActiveOrder(rows, rows[2]!.input.key, -1)

    expect(moved?.key).toBe(rows[2]!.input.key)
    expect(moved!.orderKey > "b" && moved!.orderKey < "d").toBe(true)
  })

  test("active order keys survive and sort as fractional strings", () => {
    const key = activeOrderKeyBetween(null, "b")
    expect(key).not.toBeNull()
    expect(key! < "b").toBe(true)

    const rows = [row("late", { activeOrderKey: "z" }), row("early", { activeOrderKey: "b" })]
    expect(sortActiveRows(rows).map((item) => item.input.id)).toEqual(["early", "late"])
  })

  test("an un-settled row anchors above the saved Active order", () => {
    const plain = row("plain", { activeOrderKey: "a" }, { created: NOW - 100_000 })
    const reopened = row("reopened", { unsettledAt: NOW }, { created: NOW - 100_000 })

    expect(sortActiveRows([plain, reopened]).map((item) => item.input.id)).toEqual(["reopened", "plain"])
  })
})

describe("shelf visibility", () => {
  test("a collapsed shelf keeps only the route row", () => {
    const rows = [row("a"), row("b")]

    expect(
      visibleShelfRows({ rows, expanded: false, routeKey: rows[1]!.input.key }).map((item) => item.input.id),
    ).toEqual(["b"])
    expect(visibleShelfRows({ rows, expanded: true, routeKey: rows[1]!.input.key })).toHaveLength(2)
  })
})

describe("selection and action sweeps", () => {
  const ordered = ["a", "b", "c", "d"]

  test("modified click starts from the open row and keeps the range anchor when deselecting", () => {
    expect(toggleT3Selection({ keys: [], key: "b", open: "a", ordered })).toEqual({
      keys: ["a", "b"],
      anchor: "b",
    })

    expect(toggleT3Selection({ keys: ["a", "b"], anchor: "b", key: "b", open: "a", ordered })).toEqual({
      keys: ["a"],
      anchor: "b",
    })
  })

  test("shift range adds to the selection and starts from the open row", () => {
    expect(rangeT3Selection({ keys: [], key: "c", open: "b", ordered })).toEqual({
      keys: ["b", "c"],
      anchor: "b",
    })

    expect(rangeT3Selection({ keys: ["a", "c"], anchor: "c", key: "d", ordered })).toEqual({
      keys: ["a", "c", "d"],
      anchor: "c",
    })
  })

  test("an action sweep covers same-section rows and skips rows the action cannot apply to", () => {
    expect(t3SweepKeys({ ordered, origin: "a", target: "c" })).toEqual(["a", "b", "c"])
    expect(t3SweepKeys({ ordered, origin: "d", target: "b", allowed: (key) => key !== "c" })).toEqual(["b", "d"])
  })

  test("the row model reference uses the provider and model", () => {
    expect(t3ModelLabel({ providerID: "openai", id: "gpt-test" })).toBe("openai/gpt-test")
    expect(t3ModelLabel(undefined)).toBeUndefined()
  })
})

test("raised hand accepts the status it was given", () => {
  const status: T3Status = "approval"

  expect(t3RaisedHand({ status, meta: { snoozedUntil: NOW + 1 } })).toBe(true)
})
