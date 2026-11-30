import { describe, expect, test } from "bun:test"
import type { SessionInfo } from "@opencode/client/promise"
import {
  beginT3Load,
  failT3Load,
  finishT3Load,
  initialT3Page,
  planT3Load,
  T3_PAGE_LIMIT,
  type T3PageState,
} from "./source-model"

function session(id: number): SessionInfo {
  // SAFETY: the page planner reads only ids, times, and the archive marker; these fixture sessions exercise that shape.
  return {
    id: `ses_${id}`,
    projectID: "proj",
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: id, updated: id },
    location: { directory: "/work" },
  } as SessionInfo
}

function data(ids: number[]) {
  return ids.map(session)
}

function finish(state: T3PageState, ids: number[], next: string | undefined, mode: "first" | "more") {
  return finishT3Load(state, { data: data(ids), cursor: { next } }, mode)
}

describe("T3 session pages", () => {
  test("a refresh after two pages requests the first page without a cursor", () => {
    const first = finish(initialT3Page(), Array.from({ length: T3_PAGE_LIMIT }, (_, i) => 200 - i), "c2", "first")
    const second = finish(first, Array.from({ length: T3_PAGE_LIMIT }, (_, i) => 150 - i), "c3", "more")

    expect(second.sessions).toHaveLength(100)
    expect(second.cursor).toBe("c3")
    expect(planT3Load(second, "first")).toEqual({ mode: "first" })
    expect(beginT3Load(second, planT3Load(second, "first")!).cursor).toBe("c3")

    const refreshed = finish(second, Array.from({ length: T3_PAGE_LIMIT }, (_, i) => 300 - i), "c4", "first")
    expect(refreshed.sessions.map((item) => item.id)).toEqual(
      Array.from({ length: T3_PAGE_LIMIT }, (_, i) => `ses_${300 - i}`),
    )
    expect(refreshed.sessions).toHaveLength(T3_PAGE_LIMIT)
    expect(refreshed.cursor).toBe("c4")
  })

  test("load more advances from the saved cursor and joins without duplicates", () => {
    const first = finish(initialT3Page(), [5, 4], "c2", "first")
    expect(planT3Load(first, "more")).toEqual({ mode: "more", cursor: "c2" })

    const more = beginT3Load(first, planT3Load(first, "more")!)
    const joined = finish(more, [4, 3, 2], "c3", "more")
    expect(joined.sessions.map((item) => item.id)).toEqual(["ses_5", "ses_4", "ses_3", "ses_2"])
    expect(joined.cursor).toBe("c3")
  })

  test("retry repeats a failed more request or starts over when the first page failed", () => {
    const loaded = finish(initialT3Page(), [5, 4], "c2", "first")
    const failedMore = failT3Load(beginT3Load(loaded, planT3Load(loaded, "more")!))

    expect(failedMore.lastMode).toBe("more")
    expect(planT3Load(failedMore, "retry")).toEqual({ mode: "more", cursor: "c2" })

    const failedFirst = failT3Load(beginT3Load(loaded, planT3Load(loaded, "first")!))
    expect(planT3Load(failedFirst, "retry")).toEqual({ mode: "first" })
  })

  test("more stays false when the last page is short, even though the server returns a cursor", () => {
    const page = finish(initialT3Page(), [3, 2], "next", "first")

    expect(page.more).toBe(false)
    expect(page.cursor).toBe("next")
  })
})
