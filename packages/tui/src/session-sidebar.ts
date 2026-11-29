// Session sidebar model, ported from the T3 Code sidebar (apps/web/src/components/Sidebar.tsx,
// Sidebar.logic.ts and packages/client-runtime/src/state/threadSettled.ts).
// The functions here are pure so the dialog stays a view over them and tests can cover behavior.

export type SessionSidebarInput = {
  id: string
  parentID?: string
  title?: string
  directory?: string
  path?: string
  time: { created: number; updated: number; archived?: number }
}

export type SessionSidebarMeta = {
  snoozedUntil?: number
  snoozedAt?: number
  snoozedQuestions?: string[]
  visitedAt?: number
  completedAt?: number
  failedAt?: number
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

/**
 * Section assignment follows T3: archived (settled) first, then an effective
 * snooze, then pinned, then the Working shelf for running sessions, then the
 * active inbox.
 */
export function partitionSessionSidebar(input: {
  sessions: readonly SessionSidebarInput[]
  meta: (session: SessionSidebarInput) => SessionSidebarMeta
  activity: (session: SessionSidebarInput) => SessionSidebarActivity
  pinned: readonly string[]
  now: number
}): SessionSidebarSections {
  const visible = input.sessions.filter((session) => session.parentID === undefined)
  const byID = new Map(visible.map((session) => [session.id, session]))
  const pinnedSet = new Set(input.pinned.filter((id) => byID.has(id)))
  const rows = visible.map((session) => ({
    session,
    state: sessionSidebarState({
      session,
      meta: input.meta(session),
      activity: input.activity(session),
      now: input.now,
    }),
  }))
  const pinnedOrder = new Map(input.pinned.map((id, index) => [id, index]))
  return {
    pinned: rows
      .filter((row) => !row.state.archived && !row.state.snoozed && pinnedSet.has(row.session.id))
      .toSorted(
        (a, b) =>
          (pinnedOrder.get(a.session.id) ?? 0) - (pinnedOrder.get(b.session.id) ?? 0) ||
          b.session.time.updated - a.session.time.updated,
      ),
    active: rows
      .filter(
        (row) =>
          !row.state.archived && !row.state.snoozed && !pinnedSet.has(row.session.id) && row.state.status !== "working",
      )
      .toSorted((a, b) => b.session.time.updated - a.session.time.updated),
    working: rows
      .filter(
        (row) =>
          !row.state.archived && !row.state.snoozed && !pinnedSet.has(row.session.id) && row.state.status === "working",
      )
      .toSorted((a, b) => b.session.time.updated - a.session.time.updated),
    snoozed: rows
      .filter((row) => row.state.snoozed)
      .toSorted(
        (a, b) =>
          (a.state.snoozedUntil ?? Number.MAX_SAFE_INTEGER) - (b.state.snoozedUntil ?? Number.MAX_SAFE_INTEGER) ||
          b.session.time.updated - a.session.time.updated,
      ),
    settled: rows
      .filter((row) => row.state.archived)
      .toSorted(
        (a, b) =>
          (b.session.time.archived ?? 0) - (a.session.time.archived ?? 0) ||
          b.session.time.updated - a.session.time.updated,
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
