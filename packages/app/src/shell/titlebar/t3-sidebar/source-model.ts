import type { SessionInfo } from "@opencode/client/promise"

export const T3_PAGE_LIMIT = 50

export type T3PageMode = "first" | "more"

export type T3PageState = {
  sessions: readonly SessionInfo[]
  cursor?: string
  more: boolean
  loading: boolean
  failed: boolean
  lastMode?: T3PageMode
}

export type T3ListResponse = {
  data: readonly SessionInfo[]
  cursor: { next?: string | null }
}

export type T3LoadKind = "first" | "more" | "retry"

export function initialT3Page(): T3PageState {
  return { sessions: [], cursor: undefined, more: false, loading: false, failed: false }
}

/**
 * Which request a page needs. A refresh is always the first page and never carries a cursor; only loading more
 * advances from the page's saved cursor. Retry repeats whichever request failed.
 */
export function planT3Load(page: T3PageState, kind: T3LoadKind): { mode: T3PageMode; cursor?: string } | undefined {
  if (kind === "first") return { mode: "first" }

  if (kind === "retry" && page.lastMode !== "more") return { mode: "first" }

  if (page.cursor === undefined) return kind === "more" ? undefined : { mode: "first" }

  return { mode: "more", cursor: page.cursor }
}

export function beginT3Load(page: T3PageState, plan: { mode: T3PageMode; cursor?: string }): T3PageState {
  return {
    ...page,
    loading: true,
    failed: false,
    // Remember the request in flight so a failure retries the same page rather than replacing a long list with its
    // newest page.
    lastMode: plan.mode,
    cursor: plan.mode === "more" ? (plan.cursor ?? page.cursor) : page.cursor,
  }
}

export function finishT3Load(
  page: T3PageState,
  response: T3ListResponse,
  mode: T3PageMode,
  limit = T3_PAGE_LIMIT,
): T3PageState {
  const next = response.cursor.next ?? undefined

  const sessions =
    mode === "more"
      ? [
          ...page.sessions,
          ...response.data.filter((session) => !page.sessions.some((existing) => existing.id === session.id)),
        ]
      : [...response.data]

  return {
    sessions,
    cursor: next,
    // The server returns a next cursor even for a short final page; a full page is what says more may exist.
    more: response.data.length > 0 && response.data.length === limit && next !== undefined,
    loading: false,
    failed: false,
    lastMode: mode,
  }
}

export function failT3Load(page: T3PageState): T3PageState {
  return { ...page, loading: false, failed: true }
}
