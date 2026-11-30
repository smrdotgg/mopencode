// Session sidebar model, ported from the T3 Code sidebar (apps/web/src/components/Sidebar.tsx,
// Sidebar.logic.ts and packages/client-runtime/src/state/threadSettled.ts).
// The functions here are pure so the dialog stays a view over them and tests can cover behavior.

export type SessionSidebarInput = {
  id: string
  parentID?: string
  title?: string
  directory?: string
  path?: string
  time: { created: number; updated: number; busy?: number; idle?: number; viewed?: number; archived?: number }
  outcome?: "succeeded" | "failed" | "interrupted"
}

export type SessionSidebarMeta = {
  snoozedUntil?: number
  snoozedAt?: number
  snoozedQuestions?: string[]
  visitedAt?: number
  completedAt?: number
  failedAt?: number
  /** When the session was last un-settled; anchors its implied Active order like T3. */
  unsettledAt?: number
  /** Manual Active order, using T3's fractional order keys. Empty means the implied anchor order. */
  activeOrderKey?: string
}

export type SessionSidebarActivity = {
  // `running` is the current client status; `busy` and `retry` remain accepted so older callers
  // (and the operation vocabulary from the first port) keep classifying as working.
  status?: "idle" | "running" | "busy" | "retry"
  approvals?: number
  questions?: string[]
}

export type SessionSidebarStatus = "approval" | "input" | "working" | "failed" | "woke" | "done" | "ready"

export type SessionSidebarState = {
  status: SessionSidebarStatus
  archived: boolean
  snoozed: boolean
  snoozedUntil?: number
  woke: boolean
  unread: boolean
}

export type SessionSidebarSections = {
  pinned: SessionSidebarRow[]
  active: SessionSidebarRow[]
  working: SessionSidebarRow[]
  snoozed: SessionSidebarRow[]
  settled: SessionSidebarRow[]
}

export type SessionSidebarRow = {
  session: SessionSidebarInput
  state: SessionSidebarState
  meta: SessionSidebarMeta
}

export type SessionSidebarShelves = {
  working: boolean
  snoozed: boolean
  settled: boolean
}

export const DEFAULT_SHELVES: SessionSidebarShelves = {
  working: false,
  snoozed: false,
  settled: false,
}

/** A wake so far out it never comes; the session stays snoozed until woken by hand. */
export const INDEFINITE_SNOOZE_UNTIL = Date.UTC(9999, 11, 31, 23, 59, 59)
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

export function isIndefiniteSnooze(until: number) {
  return until >= INDEFINITE_SNOOZE_UNTIL
}

// Only a request for the user or a fresh failure ends a snooze early. Completed runs never do.
export function sessionRaisedHand(input: { activity: SessionSidebarActivity; meta: SessionSidebarMeta }): boolean {
  if ((input.activity.approvals ?? 0) > 0) return true
  const questions = input.activity.questions ?? []
  const known = new Set(input.meta.snoozedQuestions ?? [])
  if (questions.some((id) => !known.has(id))) return true
  return input.meta.failedAt !== undefined && (input.meta.snoozedAt ?? 0) < input.meta.failedAt
}

export function effectiveSnoozed(input: { activity: SessionSidebarActivity; meta: SessionSidebarMeta; now: number }) {
  const until = input.meta.snoozedUntil
  if (until === undefined) return false
  if (until <= input.now) return false
  return !sessionRaisedHand(input)
}

export function hasUnseenCompletion(meta: SessionSidebarMeta) {
  if (meta.completedAt === undefined) return false
  if (meta.visitedAt === undefined) return false
  return meta.completedAt > meta.visitedAt
}

export function hasUnseenFailure(meta: SessionSidebarMeta) {
  if (meta.failedAt === undefined) return false
  return meta.visitedAt === undefined || meta.failedAt > meta.visitedAt
}

/**
 * A wake the user has not seen yet. T3 keeps a Woke badge until the session is
 * visited, and an early hand-raise wake outranks the scheduled wake time.
 */
export function sessionWoke(input: { meta: SessionSidebarMeta; now: number }) {
  const until = input.meta.snoozedUntil
  if (until === undefined) return false
  if (sessionRaisedHand({ activity: {}, meta: input.meta })) return false
  if (until > input.now) return false
  return input.meta.visitedAt === undefined || input.meta.visitedAt < until
}

export function sessionSidebarState(input: {
  activity: SessionSidebarActivity
  meta: SessionSidebarMeta
  session: SessionSidebarInput
  now: number
}): SessionSidebarState {
  const archived = input.session.time.archived !== undefined
  const snoozed = !archived && effectiveSnoozed(input)
  const woke = !archived && !snoozed && sessionWoke({ meta: input.meta, now: input.now })
  return {
    status: sessionSidebarStatus({ ...input, snoozed, woke }),
    archived,
    snoozed,
    snoozedUntil: snoozed ? input.meta.snoozedUntil : undefined,
    woke,
    unread: !archived && hasUnseenCompletion(input.meta),
  }
}

function sessionSidebarStatus(input: {
  activity: SessionSidebarActivity
  meta: SessionSidebarMeta
  snoozed: boolean
  woke: boolean
}): SessionSidebarStatus {
  if ((input.activity.approvals ?? 0) > 0) return "approval"
  if ((input.activity.questions?.length ?? 0) > 0) return "input"
  if (hasUnseenFailure(input.meta)) return "failed"
  if (input.activity.status === "running" || input.activity.status === "busy" || input.activity.status === "retry")
    return "working"
  if (input.woke) return "woke"
  if (hasUnseenCompletion(input.meta)) return "done"
  return "ready"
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

/**
 * A key that sorts strictly between two neighbours, matching T3's fractional
 * Active order keys. Null bounds mean the top and bottom of the section.
 */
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

export function sessionActiveOrderKey(row: Pick<SessionSidebarRow, "session" | "meta">) {
  return row.meta.activeOrderKey || impliedActiveOrderKey(Math.max(row.session.time.created, row.meta.unsettledAt ?? 0))
}

/** T3's Active order: unarranged and reopened sessions first, then the saved manual order. */
export function sortActiveSessionRows(rows: readonly SessionSidebarRow[]) {
  const keys = new Map(rows.map((row) => [row, sessionActiveOrderKey(row)]))
  return [...rows].sort(
    (left, right) =>
      (keys.get(left)! < keys.get(right)! ? -1 : keys.get(left)! > keys.get(right)! ? 1 : 0) ||
      left.session.id.localeCompare(right.session.id),
  )
}

/** Move one Active row one step and return the order key to persist for it. */
export function moveActiveSessionOrder(rows: readonly SessionSidebarRow[], sessionID: string, direction: -1 | 1) {
  const ordered = sortActiveSessionRows(rows)
  const index = ordered.findIndex((row) => row.session.id === sessionID)
  const target = index + direction
  if (index === -1 || target < 0 || target >= ordered.length) return undefined
  const swapped = [...ordered]
  const moved = swapped[index]!
  swapped[index] = swapped[target]!
  swapped[target] = moved
  const before = swapped[target - 1]
  const after = swapped[target + 1]
  const orderKey = activeOrderKeyBetween(
    before ? sessionActiveOrderKey(before) : null,
    after ? sessionActiveOrderKey(after) : null,
  )
  return orderKey ? { sessionID, orderKey } : undefined
}

/**
 * How long a session that stopped working stays in the Working shelf. T3 holds
 * the row for two seconds so an orchestrator run that ends moments before its
 * continuation starts does not flicker through Active.
 */
export const SESSION_WORKING_EXIT_GRACE_MS = 2_000

export type SessionWorkingState = {
  /** Whether the sidebar still shelves the session under Working, including the exit grace. */
  working: boolean
  /** Set while a stopped run is inside its exit grace. */
  deadline?: number
  /** When the session last left Working, used to return it to the top of Active. */
  returnedAt?: number
}

export type SessionWorkingObservation = {
  id: string
  working: boolean
  /** A failure or a request for the user leaves Working at once. */
  actionable: boolean
  /** Archived, snoozed and pinned sessions never use the Working shelf. */
  excluded: boolean
}

/**
 * The Working shelf tracker from T3's `createInboxReturnTracker`: a run that
 * stops keeps the row for the grace window, then records a return time so the
 * row lands at the top of Active. Pure so the dialog can drive it from a clock.
 */
export function observeSessionWorking(input: {
  previous: ReadonlyMap<string, SessionWorkingState>
  observations: readonly SessionWorkingObservation[]
  now: number
  graceMs?: number
}) {
  const grace = input.graceMs ?? SESSION_WORKING_EXIT_GRACE_MS
  const states = new Map<string, SessionWorkingState>()
  let nextDeadline: number | undefined
  for (const observation of input.observations) {
    const previous = input.previous.get(observation.id)
    if (observation.working) {
      states.set(observation.id, { working: true, returnedAt: previous?.returnedAt })
      continue
    }
    if (!previous?.working) {
      states.set(observation.id, { working: false, returnedAt: previous?.returnedAt })
      continue
    }
    if (observation.actionable || observation.excluded) {
      states.set(observation.id, { working: false, returnedAt: input.now })
      continue
    }
    const deadline = previous.deadline ?? input.now + grace
    if (deadline > input.now) {
      states.set(observation.id, { working: true, deadline, returnedAt: previous.returnedAt })
      nextDeadline = nextDeadline === undefined ? deadline : Math.min(nextDeadline, deadline)
      continue
    }
    states.set(observation.id, { working: false, returnedAt: deadline })
  }
  return { states, nextDeadline }
}

function latestTimestamp(...values: Array<number | undefined>) {
  return Math.max(...values.flatMap((value) => (value === undefined ? [] : [value])))
}

/** Section assignment follows T3: archived (settled), then an effective snooze, then Pinned, Working, Active. */
export function partitionSessionSidebar(input: {
  sessions: readonly SessionSidebarInput[]
  meta: (session: SessionSidebarInput) => SessionSidebarMeta
  activity: (session: SessionSidebarInput) => SessionSidebarActivity
  pinned: readonly string[]
  now: number
  /** T3's Working section setting. When off, working sessions stay in manually ordered Active. */
  workingShelf?: boolean
  /** Override for the Working shelf, including the exit grace. Defaults to the row status. */
  working?: (session: SessionSidebarInput) => boolean
  /** When the session last returned from Working, for Active's recent-return order. */
  returnedAt?: (session: SessionSidebarInput) => number | undefined
}): SessionSidebarSections {
  const workingShelf = input.workingShelf ?? true
  const visible = input.sessions.filter((session) => session.parentID === undefined)
  const byID = new Map(visible.map((session) => [session.id, session]))
  const pinnedSet = new Set(input.pinned.filter((id) => byID.has(id)))
  const rows = visible.map((session) => {
    const meta = input.meta(session)
    return {
      session,
      meta,
      state: sessionSidebarState({
        session,
        meta,
        activity: input.activity(session),
        now: input.now,
      }),
    }
  })
  const inWorkingShelf = (row: SessionSidebarRow) =>
    workingShelf && (input.working?.(row.session) ?? row.state.status === "working")
  const pinnedOrder = new Map(input.pinned.map((id, index) => [id, index]))
  const active = rows
    .filter(
      (row) => !row.state.archived && !row.state.snoozed && !pinnedSet.has(row.session.id) && !inWorkingShelf(row),
    )
    .toSorted((left, right) =>
      workingShelf
        ? latestTimestamp(right.session.time.updated, right.session.time.idle, input.returnedAt?.(right.session)) -
            latestTimestamp(left.session.time.updated, left.session.time.idle, input.returnedAt?.(left.session)) ||
          left.session.id.localeCompare(right.session.id)
        : 0,
    )
  return {
    pinned: rows
      .filter((row) => !row.state.archived && !row.state.snoozed && pinnedSet.has(row.session.id))
      .toSorted(
        (a, b) =>
          (pinnedOrder.get(a.session.id) ?? 0) - (pinnedOrder.get(b.session.id) ?? 0) ||
          b.session.time.updated - a.session.time.updated ||
          a.session.id.localeCompare(b.session.id),
      ),
    active: workingShelf ? active : sortActiveSessionRows(active),
    working: rows
      .filter(
        (row) => !row.state.archived && !row.state.snoozed && !pinnedSet.has(row.session.id) && inWorkingShelf(row),
      )
      .toSorted((a, b) => b.session.time.updated - a.session.time.updated || a.session.id.localeCompare(b.session.id)),
    snoozed: rows
      .filter((row) => row.state.snoozed)
      .toSorted(
        (a, b) =>
          (a.state.snoozedUntil ?? Number.MAX_SAFE_INTEGER) - (b.state.snoozedUntil ?? Number.MAX_SAFE_INTEGER) ||
          b.session.time.updated - a.session.time.updated ||
          a.session.id.localeCompare(b.session.id),
      ),
    settled: rows
      .filter((row) => row.state.archived)
      .toSorted(
        (a, b) =>
          (b.session.time.archived ?? 0) - (a.session.time.archived ?? 0) ||
          b.session.time.updated - a.session.time.updated ||
          a.session.id.localeCompare(b.session.id),
      ),
  }
}

export type SnoozePreset = {
  id: string
  label: string
  whenLabel: string
  until: number
}

/** T3's default presets: two durations, this evening, tomorrow, next week, indefinitely. */
export function snoozePresets(now: number, formatTime = defaultTimeLabel): SnoozePreset[] {
  const date = new Date(now)
  const at = (days: number, hours: number, minutes: number) => {
    const wake = new Date(now)
    wake.setDate(wake.getDate() + days)
    wake.setHours(hours, minutes, 0, 0)
    return wake.getTime() > now ? wake.getTime() : undefined
  }
  const presets: Array<{ id: string; label: string; until?: number }> = [
    { id: "after:60", label: "In 1 hour", until: now + HOUR },
    { id: "after:180", label: "In 3 hours", until: now + 3 * HOUR },
    { id: "at:today:18:00", label: "This evening", until: at(0, 18, 0) },
    { id: "at:tomorrow:09:00", label: "Tomorrow", until: at(1, 9, 0) },
    { id: "at:next-week", label: "Next week", until: nextMonday(date).getTime() },
  ]
  const seen = new Set<number>()
  const rows = presets.flatMap((preset) => {
    if (preset.until === undefined) return []
    const minute = Math.floor(preset.until / 60_000)
    if (seen.has(minute)) return []
    seen.add(minute)
    return [{ id: preset.id, label: preset.label, whenLabel: formatTime(preset.until), until: preset.until }]
  })
  rows.sort((a, b) => a.until - b.until)
  return [...rows, { id: "indefinite", label: "Indefinitely", whenLabel: "", until: INDEFINITE_SNOOZE_UNTIL }]
}

function nextMonday(now: Date) {
  const days = (1 - now.getDay() + 7) % 7 || 7
  const date = new Date(now)
  date.setDate(date.getDate() + days)
  date.setHours(9, 0, 0, 0)
  return date
}

function defaultTimeLabel(until: number) {
  const date = new Date(until)
  const now = new Date()
  const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
  if (date.toDateString() === now.toDateString()) return time
  return `${date.toLocaleDateString(undefined, { weekday: "short" })} ${time}`
}

/** "In 3 hours", "In 90 minutes", "In 2 days": the largest unit that divides evenly. */
export function durationLabel(minutes: number) {
  if (minutes % (24 * 60) === 0) return `In ${minutes / (24 * 60)} ${minutes === 24 * 60 ? "day" : "days"}`
  if (minutes % 60 === 0) return `In ${minutes / 60} ${minutes === 60 ? "hour" : "hours"}`
  return `In ${minutes} ${minutes === 1 ? "minute" : "minutes"}`
}

/**
 * A custom snooze from `90m`, `3h`, `2d` or a `YYYY-MM-DD HH:MM` local time.
 * Returns undefined for input that does not wake in the future.
 */
export function parseCustomSnooze(text: string, now: number): number | undefined {
  const value = text.trim().toLowerCase()
  const duration = /^(\d+(?:\.\d+)?)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)$/.exec(value)
  if (duration) {
    const amount = Number(duration[1])
    const unit = duration[2].startsWith("d") ? DAY : duration[2].startsWith("h") ? HOUR : 60_000
    const until = now + amount * unit
    return until > now ? until : undefined
  }
  const date = /^(\d{4})-(\d{2})-(\d{2})[ t](\d{2}):(\d{2})$/.exec(value)
  if (!date) return undefined
  const until = new Date(
    Number(date[1]),
    Number(date[2]) - 1,
    Number(date[3]),
    Number(date[4]),
    Number(date[5]),
    0,
    0,
  ).getTime()
  return until > now ? until : undefined
}

/** T3's row label: a compact "2h" / "3d" countdown, "∞" for indefinite snoozes. */
export function snoozeWakeLabel(until: number, now: number) {
  if (isIndefiniteSnooze(until)) return "∞"
  if (until <= now) return "now"
  const minutes = Math.max(1, Math.floor(until / 60_000) - Math.floor(now / 60_000))
  if (minutes < 60) return `${minutes}m`
  if (minutes < 24 * 60) return `${Math.ceil(minutes / 60)}h`
  return `${Math.ceil(minutes / (24 * 60))}d`
}

export function relativeTime(timestamp: number, now: number) {
  const minutes = Math.floor((now - timestamp) / 60_000)
  if (minutes < 1) return "now"
  if (minutes < 60) return `${minutes}m`
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`
  if (minutes < 7 * 24 * 60) return `${Math.floor(minutes / (24 * 60))}d`
  return new Date(timestamp).toLocaleDateString(undefined, { month: "short", day: "numeric" })
}

/** Shelf headers are clickable in T3; in the dialog the selected row picks its shelf. */
export function shelfForSection(section: keyof SessionSidebarSections): keyof SessionSidebarShelves | undefined {
  if (section === "working") return "working"
  if (section === "snoozed") return "snoozed"
  if (section === "settled") return "settled"
  return undefined
}

/** The route session stays visible even when its shelf is collapsed, as T3's routeThreadOnly does. */
export function visibleSectionRows(input: { rows: SessionSidebarRow[]; expanded: boolean; routeSessionID?: string }) {
  if (input.expanded) return input.rows
  return input.rows.filter((row) => row.session.id === input.routeSessionID)
}
