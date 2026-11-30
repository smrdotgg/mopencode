import { batch } from "solid-js"
import { produce } from "solid-js/store"
import { Schema } from "effect"
import { Persistence } from "@/runtime/persistence/schema"
import { Persist, persisted } from "@/runtime/persistence/storage"
import type { T3LocalArrangement } from "./arrangement"
import { DEFAULT_T3_SHELVES, type T3Meta, type T3Shelf } from "./model"

const T3State = Persistence.struct({
  /** Session key to its wake time and what was already waiting when it was snoozed. */
  snoozes: Persistence.record(
    Persistence.struct({
      until: Schema.Finite,
      at: Schema.Finite,
      questions: Persistence.array(Schema.String),
      failed: Schema.Boolean,
    }),
  ),
  /** Session key to the local visit watermark that clears Done and Woke markers. */
  visits: Persistence.record(Schema.Finite),
  /** Session key to an early wake the user has not seen. */
  woke: Persistence.record(Schema.Finite),
  /** T3's fractional manual Active order. */
  activeOrder: Persistence.record(Schema.String),
  /** When a settled session was reopened; anchors it above the saved Active order. */
  unsettled: Persistence.record(Schema.Finite),
  /** T3's Working shelf. Off keeps working sessions in manually ordered Active. */
  workingShelf: Schema.Boolean,
  /** Selected project IDs. Empty means every project. */
  scope: Persistence.array(Schema.String),
  shelves: Persistence.struct({
    working: Schema.Boolean,
    snoozed: Schema.Boolean,
    settled: Schema.Boolean,
  }),
})

const defaults = {
  snoozes: {},
  visits: {},
  woke: {},
  activeOrder: {},
  unsettled: {},
  workingShelf: true,
  scope: [],
  shelves: DEFAULT_T3_SHELVES,
}

export function createT3State() {
  const [state, setState, , ready] = persisted(Persist.global("sidebar.t3"), T3State, defaults)

  const meta = (key: string): T3Meta => {
    const snooze = state.snoozes[key]

    return {
      snoozedUntil: snooze?.until,
      snoozedAt: snooze?.at,
      snoozedQuestions: snooze?.questions,
      snoozedFailed: snooze?.failed,
      visitedAt: state.visits[key],
      wokeAt: state.woke[key],
      activeOrderKey: state.activeOrder[key],
      unsettledAt: state.unsettled[key],
    }
  }

  const drop = (field: "snoozes" | "visits" | "woke" | "activeOrder" | "unsettled", key: string) => {
    if (field === "snoozes")
      return setState(
        "snoozes",
        produce((draft) => void delete draft[key]),
      )

    if (field === "visits")
      return setState(
        "visits",
        produce((draft) => void delete draft[key]),
      )

    if (field === "woke")
      return setState(
        "woke",
        produce((draft) => void delete draft[key]),
      )

    if (field === "activeOrder")
      return setState(
        "activeOrder",
        produce((draft) => void delete draft[key]),
      )

    return setState(
      "unsettled",
      produce((draft) => void delete draft[key]),
    )
  }

  const visit = (key: string, at: number) =>
    batch(() => {
      if ((state.visits[key] ?? 0) < at) setState("visits", key, at)

      if (state.woke[key] !== undefined) drop("woke", key)

      const snooze = state.snoozes[key]

      if (snooze && snooze.until <= at) drop("snoozes", key)
    })

  return {
    ready,
    state,
    meta,
    visit,
    snooze: (key: string, until: number, questions: readonly string[], failed: boolean) =>
      setState("snoozes", key, { until, at: Date.now(), questions: [...questions], failed }),
    wake: (key: string) =>
      batch(() => {
        drop("snoozes", key)
        drop("woke", key)
        setState("visits", key, Date.now())
      }),
    snoozeOf: (key: string) => state.snoozes[key],
    setSnooze: (key: string, snooze: { until: number; at: number; questions: readonly string[]; failed: boolean }) =>
      setState("snoozes", key, { ...snooze, questions: [...snooze.questions] }),
    /** Restores only the local half of an arrangement; the caller restores Pinned order itself. */
    restoreArrangement: (key: string, arrangement: T3LocalArrangement) =>
      batch(() => {
        if (arrangement.snooze) setState("snoozes", key, { ...arrangement.snooze, questions: [...arrangement.snooze.questions] })
        else drop("snoozes", key)

        if (arrangement.wokeAt === undefined) drop("woke", key)
        else setState("woke", key, arrangement.wokeAt)

        if (arrangement.activeOrderKey === undefined) drop("activeOrder", key)
        else setState("activeOrder", key, arrangement.activeOrderKey)

        if (arrangement.unsettledAt === undefined) drop("unsettled", key)
        else setState("unsettled", key, arrangement.unsettledAt)
      }),
    /** A request, question, failure or new user message ended a snooze early. */
    raise: (key: string, at = Date.now()) =>
      batch(() => {
        drop("snoozes", key)
        setState("woke", key, at)
      }),
    dismissWoke: (key: string) =>
      batch(() => {
        drop("woke", key)
        setState("visits", key, Date.now())

        const snooze = state.snoozes[key]

        if (snooze && snooze.until <= Date.now()) drop("snoozes", key)
      }),
    setActiveOrder: (key: string, orderKey: string) => setState("activeOrder", key, orderKey),
    clearActiveOrder: (key: string) => drop("activeOrder", key),
    /** T3's settle clears Pinned, snoozed and manual Active placement; the row itself is archived natively. */
    settle: (key: string) =>
      batch(() => {
        drop("snoozes", key)
        drop("woke", key)
        drop("unsettled", key)
        drop("activeOrder", key)
      }),
    /** An un-settled row keeps its seen state and gets T3's Active anchor. */
    unsettle: (key: string, at = Date.now()) =>
      batch(() => {
        setState("unsettled", key, at)
        drop("snoozes", key)
      }),
    toggleShelf: (shelf: T3Shelf) => setState("shelves", shelf, !state.shelves[shelf]),
    setShelf: (shelf: T3Shelf, open: boolean) => setState("shelves", shelf, open),
    workingShelf: () => state.workingShelf,
    setWorkingShelf: (value: boolean) => setState("workingShelf", value),
    scope: () => state.scope,
    setScope: (projectIDs: readonly string[]) => setState("scope", [...new Set(projectIDs)]),
    prune: (key: string) =>
      batch(() => {
        for (const field of ["snoozes", "visits", "woke", "activeOrder", "unsettled"] as const) drop(field, key)
      }),
  }
}

export type T3StateStore = ReturnType<typeof createT3State>
