import { describe, expect, test } from "bun:test"
import { archiveFailed, archiveObserved, archiveSucceeded, createArchiveState, requestArchive } from "./archive-state"
import type { T3Arrangement } from "./arrangement"

const before: T3Arrangement = {
  pin: { pinned: true, pinIndex: 2 },
  local: {
    activeOrderKey: "b",
    unsettledAt: 10,
    wokeAt: 20,
    snooze: { until: 1_000, at: 500, questions: ["q"], failed: false },
  },
}

const after: T3Arrangement = {
  pin: { pinned: false, pinIndex: -1 },
  local: {},
}

describe("T3 archive coordination", () => {
  test("a successful settle applies its target arrangement", () => {
    const requested = requestArchive(createArchiveState(false), true, before, after)
    const settled = archiveSucceeded(requested.state, requested.operation.id)

    expect(settled.state.confirmed).toBe(true)
    expect(settled.state.pending).toEqual([])
    expect(settled.effects).toEqual([{ type: "apply", archived: true, arrangement: after }])
  })

  test("a queued Undo does not let the settle success restore the old arrangement", () => {
    const settle = requestArchive(createArchiveState(false), true, before, after)
    const undo = requestArchive(settle.state, false, after, before)
    const settled = archiveSucceeded(undo.state, settle.operation.id)

    expect(settled.effects).toEqual([])
    expect(settled.state.pending.map((item) => item.archived)).toEqual([false])
  })

  test("a failed Undo reconciles to the server archive and keeps the settled arrangement", () => {
    const settle = requestArchive(createArchiveState(false), true, before, after)
    const undo = requestArchive(settle.state, false, after, before)
    const undone = archiveFailed(undo.state, undo.operation.id, true)

    // The server stayed archived. The rail must stay Settled with the arrangement the settle produced, not go Active.
    expect(undone.state.confirmed).toBe(true)
    expect(undone.effects).toEqual([{ type: "reconcile", archived: true, arrangement: after }])
  })

  test("a stale reconcile from an older settle cannot override a later successful Undo", () => {
    const settle = requestArchive(createArchiveState(false), true, before, after)
    const undo = requestArchive(settle.state, false, after, before)
    // The server accepts the Undo while the failed settle's reconcile GET is still in flight.
    const undid = archiveSucceeded(undo.state, undo.operation.id)
    // That GET answers from the pre-Undo snapshot: archived. It must not flip the row back to Settled.
    const stale = archiveFailed(undid.state, settle.operation.id, true)

    expect(stale.effects).toEqual([])
    expect(stale.state.pending).toEqual([])
    expect(stale.state.settled).toBe(undo.operation.id)
    expect(stale.state.confirmed).toBe(true)
  })

  test("a failed settle restores the complete pre-settle arrangement", () => {
    const settle = requestArchive(createArchiveState(false), true, before, after)
    const failed = archiveFailed(settle.state, settle.operation.id, false)

    expect(failed.effects).toEqual([{ type: "reconcile", archived: false, arrangement: before }])
  })

  test("a server event before the failure makes the target arrangement authoritative", () => {
    const settle = requestArchive(createArchiveState(false), true, before, after)
    const observed = archiveObserved(settle.state, true)
    const failed = archiveFailed(observed, settle.operation.id, observed.confirmed)

    expect(failed.state.confirmed).toBe(true)
    expect(failed.effects).toEqual([{ type: "reconcile", archived: true, arrangement: after }])
  })

  test("an older success never applies its arrangement over a newer queued operation", () => {
    const settle = requestArchive(createArchiveState(true), false, before, after)
    const resettle = requestArchive(settle.state, true, after, before)
    const undone = archiveSucceeded(resettle.state, settle.operation.id)

    expect(undone.effects).toEqual([])
    expect(undone.state.pending).toHaveLength(1)
  })
})
