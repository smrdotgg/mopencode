import type { T3Arrangement } from "./arrangement"

export type T3ArchiveOperation = {
  id: number
  archived: boolean
  before: T3Arrangement
  after: T3Arrangement
}

export type T3ArchiveState = {
  next: number
  /** The last archive state the server confirmed, through a successful request or an event. */
  confirmed: boolean
  /** The highest request id that has settled, successfully or not. */
  settled: number
  /** Requests in send order. A later request supersedes an earlier one for UI reconciliation. */
  pending: readonly T3ArchiveOperation[]
}

export type T3ArchiveEffect =
  | { type: "apply"; archived: boolean; arrangement: T3Arrangement }
  | { type: "reconcile"; archived: boolean; arrangement: T3Arrangement }

export function createArchiveState(confirmed: boolean): T3ArchiveState {
  return { next: 0, confirmed, settled: 0, pending: [] }
}

export function requestArchive(state: T3ArchiveState, archived: boolean, before: T3Arrangement, after: T3Arrangement) {
  const operation: T3ArchiveOperation = { id: state.next + 1, archived, before, after }

  return {
    operation,
    state: { ...state, next: operation.id, pending: [...state.pending, operation] },
  }
}

export function archiveSucceeded(state: T3ArchiveState, id: number) {
  const operation = state.pending.find((item) => item.id === id)
  const none: T3ArchiveEffect[] = []

  if (!operation) return { state, effects: none }

  const latest = operation.id === latestId(state)
  const pending = state.pending.filter((item) => item.id !== id)

  const effects: T3ArchiveEffect[] = latest
    ? [{ type: "apply", archived: operation.archived, arrangement: operation.after }]
    : []

  return {
    state: { ...state, confirmed: operation.archived, settled: Math.max(state.settled, id), pending },
    effects,
  }
}

/** A failed request reconciles to the server, never to the snapshot captured when it started. */
export function archiveFailed(state: T3ArchiveState, id: number, serverArchived: boolean) {
  const operation = state.pending.find((item) => item.id === id)
  const none: T3ArchiveEffect[] = []

  if (!operation) return { state, effects: none }

  const latest = operation.id === latestId(state)
  const pending = state.pending.filter((item) => item.id !== id)

  // The server may have applied the target despite the failed response. The arrangement then belongs to the target;
  // otherwise the operation rolled back to where it started.
  const arrangement = serverArchived === operation.archived ? operation.after : operation.before

  // Its reconciliation can return after a later operation (a queued Undo) has already settled against a newer server
  // state. That late answer is stale for the row, so it may only refresh the confirmed fallback.
  const effects: T3ArchiveEffect[] =
    latest && operation.id > state.settled ? [{ type: "reconcile", archived: serverArchived, arrangement }] : []

  return {
    state: { ...state, confirmed: serverArchived, settled: Math.max(state.settled, id), pending },
    effects,
  }
}

/** A server archive event is authoritative and can arrive before the matching request settles. */
export function archiveObserved(state: T3ArchiveState, archived: boolean): T3ArchiveState {
  return state.confirmed === archived ? state : { ...state, confirmed: archived }
}

function latestId(state: T3ArchiveState) {
  return state.pending.reduce((latest, operation) => Math.max(latest, operation.id), 0)
}
