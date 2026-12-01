// The desktop/web session sidebar, ported from T3 Code's current sidebar:
// apps/web/src/components/Sidebar.logic.ts, Sidebar.tsx and
// packages/client-runtime/src/state/{threadSettled,threadSort,threadInbox}.ts.
// Everything here is pure so the permanent rail stays a view over it.

export type T3Status = "approval" | "input" | "working" | "failed" | "done" | "ready"

export type T3RowStatus = T3Status | "woke"

export type T3Snooze = {
  until: number
  at: number
  /** Questions that already existed when the row was snoozed, so only a new one wakes it. */
  questions: readonly string[]
  /** A failure that already existed when the row was snoozed, so only a fresh one wakes it. */
  failed: boolean
}

export type T3Meta = {
  snoozedUntil?: number
  snoozedAt?: number
  snoozedQuestions?: readonly string[]
  snoozedFailed?: boolean
  visitedAt?: number
  /** An early wake from a new question, approval, failure or user message. */
  wokeAt?: number
  /** T3's fractional Active order key. Missing means the implied anchor order. */
  activeOrderKey?: string
  /** Anchors a reopened row above the saved Active order, like T3's `unsettledAt`. */
  unsettledAt?: number
}

export type T3RowInput = {
  key: string
  id: string
  created: number
  updated: number
  idle?: number
  archived?: number
  status: T3Status
}

export type T3RowState = {
  status: T3RowStatus
  archived: boolean
  snoozed: boolean
  snoozedUntil?: number
  woke: boolean
}

export type T3Row = {
  input: T3RowInput
  meta: T3Meta
  state: T3RowState
}

/** The `provider/model` reference shape OpenCode uses for a session's selected model. */
export function t3ModelLabel(model: { id: string; providerID: string } | undefined) {
  return model ? `${model.providerID}/${model.id}` : undefined
}

export type T3Selection = { keys: string[]; anchor?: string }

/**
 * T3 starts a multi-selection from the open row, so Cmd/Alt-clicking another row
 * selects both. Removing the clicked row keeps the range anchor.
 */
export function toggleT3Selection(input: {
  keys: readonly string[]
  anchor?: string
  key: string
  open?: string
  ordered?: readonly string[]
}): T3Selection {
  const keys = new Set(input.keys)

  if (keys.size === 0 && input.open && input.open !== input.key && input.ordered?.includes(input.open))
    keys.add(input.open)

  const present = keys.has(input.key)

  if (present) keys.delete(input.key)
  else keys.add(input.key)

  return { keys: [...keys], anchor: present ? input.anchor : input.key }
}

/** A Shift range adds to the current selection and starts from the open row when nothing is selected. */
export function rangeT3Selection(input: {
  keys: readonly string[]
  anchor?: string
  key: string
  open?: string
  ordered: readonly string[]
}): T3Selection {
  const anchor = input.anchor ?? (input.open && input.ordered.includes(input.open) ? input.open : input.key)
  const from = input.ordered.indexOf(anchor)
  const to = input.ordered.indexOf(input.key)
  const keys = new Set(input.keys)

  if (from === -1 || to === -1) {
    keys.add(input.key)

    return { keys: [...keys], anchor: input.key }
  }

  for (let index = Math.min(from, to); index <= Math.max(from, to); index += 1) {
    const candidate = input.ordered[index]

    if (candidate) keys.add(candidate)
  }

  return { keys: [...keys], anchor }
}

/** The contiguous same-section rows an action sweep covers, as T3's `resolveSidebarSweepKeys` does. */
export function t3SweepKeys(input: {
  ordered: readonly string[]
  origin: string
  target: string
  allowed?: (key: string) => boolean
}) {
  const origin = input.ordered.indexOf(input.origin)
  const target = input.ordered.indexOf(input.target)

  if (origin === -1 || target === -1) return []

  return input.ordered
    .slice(Math.min(origin, target), Math.max(origin, target) + 1)
    .filter((key) => input.allowed?.(key) ?? true)
}

export type T3Sections = {
  pinned: T3Row[]
  active: T3Row[]
  working: T3Row[]
  snoozed: T3Row[]
  settled: T3Row[]
}

export type T3Shelf = "working" | "snoozed" | "settled"

export type T3Shelves = Record<T3Shelf, boolean>

export const DEFAULT_T3_SHELVES: T3Shelves = { working: false, snoozed: false, settled: false }

export const HOUR_MS = 60 * 60 * 1000

export const DAY_MS = 24 * HOUR_MS

/** A wake so far out it never comes; the row stays snoozed until woken by hand. */
export const INDEFINITE_SNOOZE_UNTIL = Date.UTC(9999, 11, 31, 23, 59, 59)

export function isIndefiniteSnooze(until: number) {
  return until >= INDEFINITE_SNOOZE_UNTIL
}

/**
 * Only a request for the user or a fresh failure ends a snooze early. Completed
 * runs never do: T3 keeps a snoozed long-running thread hidden until its timer.
 */
export function t3RaisedHand(input: { status: T3Status; meta: T3Meta; questions?: readonly string[] }): boolean {
  if (input.status === "approval") return true

  if (input.status === "input") {
    const known = new Set(input.meta.snoozedQuestions ?? [])
    const questions = input.questions ?? []

    // Older clients stored no ids; keep the request visible rather than hiding it.
    if (questions.length === 0) return true

    return questions.some((id) => !known.has(id))
  }

  if (input.status === "failed" && input.meta.snoozedFailed !== true) return true

  return false
}

/** T3 refuses to snooze a pending approval or a running turn; a question may be snoozed for later. */
export function canSnooze(status: T3Status) {
  return status !== "approval" && status !== "working"
}

export function t3Snoozed(input: { status: T3Status; meta: T3Meta; questions?: readonly string[]; now: number }) {
  const until = input.meta.snoozedUntil

  if (until === undefined || until <= input.now) return false

  return !t3RaisedHand(input)
}

/** A wake the user has not seen: a spent timer, or an early hand-raise. */
export function t3Woke(input: { meta: T3Meta; now: number }) {
  if (input.meta.wokeAt !== undefined) return (input.meta.visitedAt ?? 0) < input.meta.wokeAt

  const until = input.meta.snoozedUntil

  if (until === undefined || until > input.now) return false

  return (input.meta.visitedAt ?? 0) < until
}

export function t3RowState(input: {
  row: T3RowInput
  meta: T3Meta
  questions?: readonly string[]
  now: number
}): T3RowState {
  const snoozed = input.row.archived === undefined && t3Snoozed({ ...input, status: input.row.status, now: input.now })
  const woke = input.row.archived === undefined && !snoozed && t3Woke({ meta: input.meta, now: input.now })

  // T3's priority: requests, working and failures outrank a wake; a wake outranks Done and Ready.
  const status =
    woke && input.row.archived === undefined && (input.row.status === "ready" || input.row.status === "done")
      ? "woke"
      : input.row.status

  return {
    status,
    archived: input.row.archived !== undefined,
    snoozed,
    snoozedUntil: snoozed ? input.meta.snoozedUntil : undefined,
    woke,
  }
}

export function t3Row(input: { row: T3RowInput; meta: T3Meta; questions?: readonly string[]; now: number }): T3Row {
  return { input: input.row, meta: input.meta, state: t3RowState(input) }
}

const ORDER_DIGITS = "abcdefghijklmnopqrstuvwxyz"

/** Prefix of a tier that sorts before every plain key, as T3's active order does. */
const LEADING_ORDER_TIER = "0"

const IMPLIED_KEY_WIDTH = 10

const IMPLIED_KEY_MAX_MS = 26 ** IMPLIED_KEY_WIDTH - 1

function validOrderKey(key: string) {
  const digits = key.startsWith(LEADING_ORDER_TIER) ? key.slice(LEADING_ORDER_TIER.length) : key

  if (digits.length === 0) return false

  for (const character of digits) if (!ORDER_DIGITS.includes(character)) return false

  return digits.at(-1) !== ORDER_DIGITS[0]
}

function orderKeyMidpoint(before: string, after: string): string {
  if (after !== "" && before >= after) throw new Error("orderKeyMidpoint: bounds out of order")

  if (after !== "") {
    let index = 0

    while ((before.charAt(index) || ORDER_DIGITS[0]) === after.charAt(index)) index += 1

    if (index > 0) return after.slice(0, index) + orderKeyMidpoint(before.slice(index), after.slice(index))
  }

  const lower = before === "" ? 0 : ORDER_DIGITS.indexOf(before.charAt(0))
  const upper = after === "" ? ORDER_DIGITS.length : ORDER_DIGITS.indexOf(after.charAt(0))

  if (upper - lower > 1) return ORDER_DIGITS.charAt(Math.round((lower + upper) / 2))

  if (after.length > 1) return after.charAt(0)

  return ORDER_DIGITS.charAt(lower) + orderKeyMidpoint(before.slice(1), "")
}

/** A key that sorts strictly between two neighbours, matching T3's fractional Active order keys. */
export function activeOrderKeyBetween(before: string | null, after: string | null) {
  const lower = before ?? ""
  const upper = after ?? ""

  if (lower !== "" && !validOrderKey(lower)) return null

  if (upper !== "" && !validOrderKey(upper)) return null

  if (upper !== "" && lower >= upper) return null

  if (upper.startsWith(LEADING_ORDER_TIER))
    return (
      LEADING_ORDER_TIER +
      orderKeyMidpoint(lower.slice(LEADING_ORDER_TIER.length), upper.slice(LEADING_ORDER_TIER.length))
    )

  if (lower.startsWith(LEADING_ORDER_TIER))
    return LEADING_ORDER_TIER + orderKeyMidpoint(lower.slice(LEADING_ORDER_TIER.length), "")

  return orderKeyMidpoint(lower, upper)
}

/** T3's implied Active key: newest anchors first, in a tier ahead of arranged keys. */
export function impliedActiveOrderKey(anchor: number) {
  let value = IMPLIED_KEY_MAX_MS - Math.min(Math.max(anchor, 0), IMPLIED_KEY_MAX_MS)
  let digits = ""

  for (let index = 0; index < IMPLIED_KEY_WIDTH; index += 1) {
    digits = ORDER_DIGITS.charAt(value % 26) + digits
    value = Math.floor(value / 26)
  }

  return `${LEADING_ORDER_TIER}${digits}n`
}

export function activeOrderKeyOf(row: Pick<T3Row, "input" | "meta">) {
  return row.meta.activeOrderKey ?? impliedActiveOrderKey(Math.max(row.input.created, row.meta.unsettledAt ?? 0))
}

export function sortActiveRows(rows: readonly T3Row[]) {
  const keys = new Map(rows.map((row) => [row, activeOrderKeyOf(row)]))

  return [...rows].sort(
    (left, right) =>
      (keys.get(left)! < keys.get(right)! ? -1 : keys.get(left)! > keys.get(right)! ? 1 : 0) ||
      left.input.id.localeCompare(right.input.id),
  )
}

/** Move one Active row one step and return the order key to persist for it. */
export function moveActiveOrder(rows: readonly T3Row[], key: string, direction: -1 | 1) {
  const ordered = sortActiveRows(rows)
  const index = ordered.findIndex((row) => row.input.key === key)
  const target = index + direction

  if (index === -1 || target < 0 || target >= ordered.length) return

  const swapped = [...ordered]
  const moved = swapped[index]!
  swapped[index] = swapped[target]!
  swapped[target] = moved

  const before = swapped[target - 1]
  const after = swapped[target + 1]

  const orderKey = activeOrderKeyBetween(
    before ? activeOrderKeyOf(before) : null,
    after ? activeOrderKeyOf(after) : null,
  )

  return orderKey ? { key, orderKey } : undefined
}

/**
 * How long a session that stopped working stays in Working. T3 holds the row
 * for two seconds so a run that ends moments before its continuation starts
 * does not flicker through Active.
 */
export const WORKING_EXIT_GRACE_MS = 2_000

export type T3WorkingState = {
  working: boolean
  deadline?: number
  returnedAt?: number
}

export type T3WorkingObservation = {
  key: string
  working: boolean
  /** A failure or a request for the user leaves Working at once. */
  actionable: boolean
  /** Archived, snoozed and pinned rows never use the Working shelf. */
  excluded: boolean
}

/** T3's `createInboxReturnTracker`: hold a stopped run for the grace, then record its return. */
export function observeWorking(input: {
  previous: ReadonlyMap<string, T3WorkingState>
  observations: readonly T3WorkingObservation[]
  now: number
  graceMs?: number
}) {
  const grace = input.graceMs ?? WORKING_EXIT_GRACE_MS
  const states = new Map<string, T3WorkingState>()
  let nextDeadline: number | undefined

  for (const observation of input.observations) {
    const previous = input.previous.get(observation.key)

    if (observation.working) {
      states.set(observation.key, { working: true, returnedAt: previous?.returnedAt })

      continue
    }

    if (!previous?.working) {
      states.set(observation.key, { working: false, returnedAt: previous?.returnedAt })

      continue
    }

    if (observation.actionable || observation.excluded) {
      states.set(observation.key, { working: false, returnedAt: input.now })

      continue
    }

    const deadline = previous.deadline ?? input.now + grace

    if (deadline > input.now) {
      states.set(observation.key, { working: true, deadline, returnedAt: previous.returnedAt })
      nextDeadline = nextDeadline === undefined ? deadline : Math.min(nextDeadline, deadline)

      continue
    }

    states.set(observation.key, { working: false, returnedAt: deadline })
  }

  return { states, nextDeadline }
}

function latestTimestamp(...values: Array<number | undefined>) {
  return Math.max(...values.flatMap((value) => (value === undefined ? [] : [value])))
}

export function partitionRows(input: {
  rows: readonly T3Row[]
  pinned: (key: string) => boolean
  /** The saved pin order. Missing indexes sort after known ones, then by activity. */
  pinnedIndex?: (key: string) => number | undefined
  workingShelf: boolean
  /** Overrides the Working shelf, including the exit grace. Defaults to the row's status. */
  working?: (row: T3Row) => boolean
  /** When the row last returned from Working, for Active's recent-return order. */
  returnedAt?: (row: T3Row) => number | undefined
}): T3Sections {
  const pinned = input.rows.filter((row) => !row.state.archived && !row.state.snoozed && input.pinned(row.input.key))

  const pinnedKeys = new Map(
    pinned.map((row) => [row, input.pinnedIndex?.(row.input.key) ?? Number.MAX_SAFE_INTEGER] as const),
  )

  const inWorkingShelf = (row: T3Row) =>
    input.workingShelf && !input.pinned(row.input.key) && (input.working?.(row) ?? row.state.status === "working")

  const active = input.rows.filter(
    (row) => !row.state.archived && !row.state.snoozed && !input.pinned(row.input.key) && !inWorkingShelf(row),
  )

  const working = input.rows.filter(
    (row) => !row.state.archived && !row.state.snoozed && !input.pinned(row.input.key) && inWorkingShelf(row),
  )

  const activeSorted = input.workingShelf
    ? active.toSorted((left, right) => {
        const recency = (row: T3Row) => latestTimestamp(row.input.updated, row.input.idle, input.returnedAt?.(row))

        return (
          recency(right) - recency(left) ||
          left.input.id.localeCompare(right.input.id) ||
          left.input.key.localeCompare(right.input.key)
        )
      })
    : sortActiveRows(active)

  return {
    pinned: pinned.toSorted(
      (left, right) =>
        (pinnedKeys.get(left) ?? 0) - (pinnedKeys.get(right) ?? 0) ||
        right.input.updated - left.input.updated ||
        left.input.id.localeCompare(right.input.id),
    ),
    active: activeSorted,
    working: working.toSorted(
      (left, right) =>
        Math.max(right.input.created, right.input.updated) - Math.max(left.input.created, left.input.updated) ||
        left.input.id.localeCompare(right.input.id),
    ),
    snoozed: input.rows
      .filter((row) => row.state.snoozed)
      .toSorted(
        (left, right) =>
          (left.state.snoozedUntil ?? Number.MAX_SAFE_INTEGER) -
            (right.state.snoozedUntil ?? Number.MAX_SAFE_INTEGER) ||
          right.input.updated - left.input.updated ||
          left.input.id.localeCompare(right.input.id),
      ),
    settled: input.rows
      .filter((row) => row.state.archived)
      .toSorted(
        (left, right) =>
          (right.input.archived ?? 0) - (left.input.archived ?? 0) ||
          right.input.updated - left.input.updated ||
          left.input.id.localeCompare(right.input.id),
      ),
  }
}

export type T3SnoozePreset = {
  id: string
  labelKey: string
  until: number
}

/** T3's default preset set: two durations, this evening, tomorrow, next week and indefinitely. */
export function snoozePresets(now: number): T3SnoozePreset[] {
  const date = new Date(now)

  const at = (days: number, hours: number, minutes: number) => {
    const wake = new Date(now)
    wake.setDate(wake.getDate() + days)
    wake.setHours(hours, minutes, 0, 0)

    return wake.getTime() > now ? wake.getTime() : undefined
  }

  const nextMonday = () => {
    const days = (1 - date.getDay() + 7) % 7 || 7
    const wake = new Date(now)
    wake.setDate(wake.getDate() + days)
    wake.setHours(9, 0, 0, 0)

    return wake.getTime()
  }

  const presets: Array<{ id: string; labelKey: string; until?: number }> = [
    { id: "after:60", labelKey: "sidebar.t3.snooze.inHour", until: now + HOUR_MS },
    { id: "after:180", labelKey: "sidebar.t3.snooze.inThreeHours", until: now + 3 * HOUR_MS },
    { id: "today:18:00", labelKey: "sidebar.t3.snooze.thisEvening", until: at(0, 18, 0) },
    { id: "tomorrow:09:00", labelKey: "sidebar.t3.snooze.tomorrow", until: at(1, 9, 0) },
    { id: "next-week:09:00", labelKey: "sidebar.t3.snooze.nextWeek", until: nextMonday() },
  ]

  const seen = new Set<number>()

  return presets
    .flatMap((preset) => {
      if (preset.until === undefined) return []

      const minute = Math.floor(preset.until / 60_000)

      if (seen.has(minute)) return []
      seen.add(minute)

      return [{ id: preset.id, labelKey: preset.labelKey, until: preset.until }]
    })
    .sort((left, right) => left.until - right.until)
    .concat({
      id: "indefinite",
      labelKey: "sidebar.t3.snooze.indefinitely",
      until: INDEFINITE_SNOOZE_UNTIL,
    })
}

export type T3CustomSnoozeInput =
  | { mode: "duration"; amount: string; unit: "minutes" | "hours" | "days" }
  | { mode: "date"; date: string; time: string }

/** A custom snooze from a duration or a local date and time. Undefined when it does not wake in the future. */
export function customSnoozeUntil(input: T3CustomSnoozeInput, now: number): number | undefined {
  if (input.mode === "duration") {
    const amount = Number(input.amount)

    if (!Number.isFinite(amount) || amount <= 0) return

    const unit = { minutes: 60_000, hours: HOUR_MS, days: DAY_MS }[input.unit]
    const until = now + amount * unit

    return until > now ? until : undefined
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date) || !/^\d{2}:\d{2}$/.test(input.time)) return

  const wake = new Date(`${input.date}T${input.time}:00`)

  // Reject rolled-over dates and nonexistent local times during DST changes.
  if (localDate(wake) !== input.date || localTime(wake) !== input.time) return

  return wake.getTime() > now ? wake.getTime() : undefined
}

export function localDate(date: Date) {
  return `${String(date.getFullYear()).padStart(4, "0")}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`
}

export function localTime(date: Date) {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`
}

/** T3's compact wake label: "2h", "3d", "∞". */
export function snoozeWakeLabel(until: number, now: number) {
  if (isIndefiniteSnooze(until)) return "∞"

  if (until <= now) return "now"

  const minutes = Math.max(1, Math.floor(until / 60_000) - Math.floor(now / 60_000))

  if (minutes < 60) return `${minutes}m`

  if (minutes < 24 * 60) return `${Math.ceil(minutes / 60)}h`

  return `${Math.ceil(minutes / (24 * 60))}d`
}

/** A compact age, as T3's row timestamp. */
export function relativeTime(timestamp: number, now: number) {
  const minutes = Math.floor((now - timestamp) / 60_000)

  if (minutes < 1) return "now"

  if (minutes < 60) return `${minutes}m`

  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`

  if (minutes < 7 * 24 * 60) return `${Math.floor(minutes / (24 * 60))}d`

  return new Date(timestamp).toLocaleDateString(undefined, { month: "short", day: "numeric" })
}

/** T3 keeps the route row visible while its shelf is collapsed. */
export function visibleShelfRows(input: { rows: readonly T3Row[]; expanded: boolean; routeKey?: string }) {
  if (input.expanded) return input.rows

  return input.rows.filter((row) => row.input.key === input.routeKey)
}

export function shelfForSection(section: keyof T3Sections): T3Shelf | undefined {
  if (section === "working") return "working"

  if (section === "snoozed") return "snoozed"

  if (section === "settled") return "settled"
}

const SECTION_KEYS = ["pinned", "active", "working", "snoozed", "settled"] as const

export function sectionContainsKey(sections: T3Sections, key: string) {
  return SECTION_KEYS.find((section) => sections[section].some((row) => row.input.key === key))
}
