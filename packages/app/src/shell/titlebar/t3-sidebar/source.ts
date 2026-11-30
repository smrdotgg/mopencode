import { createEffect, onCleanup, untrack } from "solid-js"
import { createStore } from "solid-js/store"
import type { SessionInfo } from "@opencode/client/promise"
import { ServerConnection, useServers } from "@/runtime/server/registry"
import { useGlobal, type ServerCtx } from "@/runtime/server/runtime"

export type T3Entry = {
  /** `${server}\u0000${sessionID}`, the key local sidebar state and pins use. */
  key: string
  server: ServerConnection.Key
  conn: ServerConnection.Any
  ctx: ServerCtx
  session: SessionInfo
}

const PAGE_LIMIT = 50

const REFRESH_DELAY_MS = 250

type Bucket = "active" | "archived"

type Page = {
  sessions: SessionInfo[]
  cursor?: string
  more: boolean
  loading: boolean
  failed: boolean
}

const emptyPage = (): Page => ({ sessions: [], cursor: undefined, more: false, loading: false, failed: false })

export function t3EntryKey(server: string, sessionID: string) {
  return `${server}\u0000${sessionID}`
}

/**
 * The sidebar's session index. It loads the newest page of root sessions and of
 * settled sessions from every visible server, pages both on demand, and searches
 * titles through the server's own filter. Loaded sessions are remembered by the
 * client data layer, so live events keep the rows current.
 */
export function createT3SessionSource() {
  const global = useGlobal()
  const servers = useServers()

  const [pages, setPages] = createStore<Record<string, Page>>({})

  const [search, setSearch] = createStore<{
    query: string
    results: Array<{ server: string; session: SessionInfo }>
    cursors: Record<string, string | undefined>
    more: boolean
    loading: boolean
    failed: boolean
  }>({ query: "", results: [], cursors: {}, more: false, loading: false, failed: false })

  const controllers = new Map<string, AbortController>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  let searchAttempt = 0
  let searchTimer: ReturnType<typeof setTimeout> | undefined
  let disposed = false

  const connections = () =>
    servers.visible.flatMap((conn) => {
      const server = ServerConnection.key(conn)
      const ctx = global.serverCtx(server)

      return ctx ? [{ conn, server, ctx }] : []
    })

  const pageKey = (server: string, bucket: Bucket) => `${server}\u0000${bucket}`

  const remember = (ctx: ServerCtx, sessions: readonly SessionInfo[]) =>
    sessions.forEach((session) => ctx.data.session.remember(session))

  const entry = (
    item: { conn: ServerConnection.Any; server: ServerConnection.Key; ctx: ServerCtx },
    session: SessionInfo,
  ): T3Entry => {
    const live = item.ctx.data.session.get(session.id)

    return {
      key: t3EntryKey(item.server, session.id),
      server: item.server,
      conn: item.conn,
      ctx: item.ctx,
      // The index page owns the archive marker. A session update may arrive without it, and the server does not
      // always echo `time.archived` on the session record; moving between buckets is the authoritative signal here.
      session: {
        ...(live ?? session),
        time: { ...(live?.time ?? session.time), archived: session.time.archived },
      },
    }
  }

  const list = (
    item: { ctx: ServerCtx },
    input: { archived?: boolean; cursor?: string; search?: string },
    signal: AbortSignal,
  ) =>
    item.ctx.sdk.api.session.list(
      {
        limit: PAGE_LIMIT,
        order: "desc",
        parentID: null,
        archived: input.archived,
        cursor: input.cursor,
        search: input.search,
      },
      { signal },
    )

  const load = (item: { ctx: ServerCtx; server: ServerConnection.Key }, bucket: Bucket, cursor?: string) => {
    const key = pageKey(item.server, bucket)
    const current = pages[key] ?? emptyPage()

    controllers.get(key)?.abort()
    const controller = new AbortController()
    controllers.set(key, controller)

    setPages(key, { ...current, loading: true, failed: false })

    void Promise.try(() =>
      list(item, { archived: bucket === "archived", cursor: cursor ?? current.cursor }, controller.signal),
    ).then(
      (response) => {
        if (disposed || controller.signal.aborted) return

        remember(item.ctx, response.data)

        setPages(key, (page) => ({
          sessions: cursor
            ? [
                ...page.sessions,
                ...response.data.filter((session) => !page.sessions.some((existing) => existing.id === session.id)),
              ]
            : response.data,
          cursor: response.cursor.next ?? undefined,
          // The server returns a next cursor even for a short final page; a full page is what says more may exist.
          more: response.data.length > 0 && response.data.length === PAGE_LIMIT && response.cursor.next !== undefined,
          loading: false,
          failed: false,
        }))
      },
      () => {
        if (disposed || controller.signal.aborted) return

        setPages(key, { loading: false, failed: true })
      },
    )
  }

  const loaded = (item: { server: ServerConnection.Key }, bucket: Bucket) => !!pages[pageKey(item.server, bucket)]

  const reloadSoon = (item: { server: ServerConnection.Key }, bucket: Bucket) => {
    const key = pageKey(item.server, bucket)
    clearTimeout(timers.get(key))
    timers.set(
      key,
      setTimeout(() => {
        timers.delete(key)

        if (disposed || servers.visible.every((conn) => ServerConnection.key(conn) !== item.server)) return

        const current = connections().find((connection) => connection.server === item.server)

        if (current) load(current, bucket)
      }, REFRESH_DELAY_MS),
    )
  }

  const move = (
    item: { ctx: ServerCtx; server: ServerConnection.Key },
    sessionID: string,
    to: Bucket,
    snapshot?: SessionInfo,
  ) => {
    const current = snapshot ?? item.ctx.data.session.get(sessionID)
    const session = current && {
      ...current,
      time: {
        ...current.time,
        archived: to === "archived" ? (current.time.archived ?? Date.now()) : undefined,
      },
    }

    ;(["active", "archived"] as const).forEach((bucket) => {
      const key = pageKey(item.server, bucket)

      if (!pages[key]) return

      setPages(key, "sessions", (sessions) => sessions.filter((entry) => entry.id !== sessionID))
    })

    if (!session) return

    const key = pageKey(item.server, to)

    if (!pages[key]) return

    setPages(key, "sessions", (sessions) => [session, ...sessions])
  }

  const setArchived = (entry: T3Entry, archived: boolean) =>
    move(entry, entry.session.id, archived ? "archived" : "active", {
      ...entry.session,
      time: { ...entry.session.time, archived: archived ? Date.now() : undefined },
    })

  const prune = (item: { server: ServerConnection.Key }, sessionID: string) => {
    ;(["active", "archived"] as const).forEach((bucket) => {
      const key = pageKey(item.server, bucket)

      if (!pages[key]) return

      setPages(key, "sessions", (sessions) => sessions.filter((entry) => entry.id !== sessionID))
    })
  }

  // A visible server loads both first pages once. Watching the connection status also retries a server that comes
  // back after a disconnect, while an offline server keeps the rows it last showed.
  createEffect(() => {
    connections().forEach((item) => {
      const status = item.ctx.sdk.connection.status()

      untrack(() => {
        if (status !== "connected") return
        if (!loaded(item, "active")) load(item, "active")
        if (!loaded(item, "archived")) load(item, "archived")
      })

      onCleanup(item.ctx.data.on("session.created", () => reloadSoon(item, "active")))
      onCleanup(item.ctx.data.on("session.archived", (event) => move(item, event.data.sessionID, "archived")))
      onCleanup(item.ctx.data.on("session.unarchived", (event) => move(item, event.data.sessionID, "active")))
      onCleanup(item.ctx.data.on("session.deleted", (event) => prune(item, event.data.sessionID)))
    })
  })

  onCleanup(() => {
    disposed = true
    clearTimeout(searchTimer)
    controllers.forEach((controller) => controller.abort())
    controllers.clear()
    timers.forEach((timer) => clearTimeout(timer))
    timers.clear()
  })

  const active = () =>
    connections().flatMap((item) =>
      (pages[pageKey(item.server, "active")]?.sessions ?? []).map((session) => entry(item, session)),
    )

  const archived = () =>
    connections().flatMap((item) =>
      (pages[pageKey(item.server, "archived")]?.sessions ?? []).map((session) => entry(item, session)),
    )

  const entries = () => {
    const seen = new Set<string>()

    return [...active(), ...archived()].filter((row) => {
      if (seen.has(row.key)) return false
      seen.add(row.key)

      return true
    })
  }

  const find = (key: string) => entries().find((entry) => entry.key === key)

  const searchEntries = () =>
    search.results.flatMap((result) => {
      const item = connections().find((connection) => connection.server === result.server)

      return item ? [entry(item, result.session)] : []
    })

  const runSearch = (query: string, more = false) => {
    const attempt = ++searchAttempt

    setSearch({ loading: true, failed: false })

    void Promise.allSettled(
      connections().map((item) => {
        const cursor = more ? search.cursors[item.server] : undefined

        if (more && cursor === undefined) return Promise.resolve(undefined)

        return list(item, { cursor, search: query }, new AbortController().signal).then((response) => {
          if (disposed || attempt !== searchAttempt) return

          remember(item.ctx, response.data)

          return {
            server: item.server,
            sessions: response.data,
            next: response.cursor.next,
          }
        })
      }),
    ).then((results) => {
      if (disposed || attempt !== searchAttempt) return

      const data = results.flatMap((result) => (result.status === "fulfilled" && result.value ? [result.value] : []))
      const failure = results.some((result) => result.status === "rejected")

      setSearch((current) => {
        const joined = more
          ? [
              ...current.results,
              ...data.flatMap((item) => item.sessions.map((session) => ({ server: item.server, session }))),
            ]
          : data.flatMap((item) => item.sessions.map((session) => ({ server: item.server, session })))
        const seen = new Set<string>()
        const unique = joined.filter((result) => {
          const key = t3EntryKey(result.server, result.session.id)

          if (seen.has(key)) return false
          seen.add(key)

          return true
        })
        const cursors = { ...current.cursors }

        data.forEach((item) => (cursors[item.server] = item.next ?? undefined))

        return {
          results: unique,
          cursors,
          more: data.some((item) => item.sessions.length === PAGE_LIMIT && item.next !== undefined),
          loading: false,
          failed: failure && data.length === 0,
        }
      })
    })
  }

  const searchNow = (query: string) => {
    clearTimeout(searchTimer)

    if (!query.trim()) {
      ++searchAttempt
      setSearch({ query, results: [], cursors: {}, more: false, loading: false, failed: false })

      return
    }

    setSearch("query", query)
    searchTimer = setTimeout(() => runSearch(query), 250)
  }

  const loadMoreSearch = () => {
    if (search.loading || !search.more) return
    runSearch(search.query, true)
  }

  const loadMoreActive = () =>
    connections().forEach((item) => {
      const page = pages[pageKey(item.server, "active")]

      if (page?.more && !page.loading) load(item, "active", page.cursor)
    })

  const loadMoreArchived = () =>
    connections().forEach((item) => {
      const page = pages[pageKey(item.server, "archived")]

      if (page?.more && !page.loading) load(item, "archived", page.cursor)
    })

  const loading = () =>
    connections().some((item) => {
      if (item.ctx.sdk.connection.status() !== "connected") return false
      const activePage = pages[pageKey(item.server, "active")]
      const archivedPage = pages[pageKey(item.server, "archived")]

      return !activePage || activePage.loading || !!archivedPage?.loading
    })

  const activeMore = () => connections().some((item) => !!pages[pageKey(item.server, "active")]?.more)

  const archivedMore = () => connections().some((item) => !!pages[pageKey(item.server, "archived")]?.more)

  const failed = () =>
    connections().some(
      (item) => !!pages[pageKey(item.server, "active")]?.failed || !!pages[pageKey(item.server, "archived")]?.failed,
    )

  const retry = () =>
    connections().forEach((item) => {
      if (pages[pageKey(item.server, "active")]?.failed) load(item, "active")
      if (pages[pageKey(item.server, "archived")]?.failed) load(item, "archived")
    })

  return {
    connections,
    active,
    archived,
    entries,
    find,
    setArchived,
    search: searchNow,
    searchState: search,
    searchEntries,
    loadMoreSearch,
    loadMoreActive,
    loadMoreArchived,
    activeMore,
    archivedMore,
    loading,
    failed,
    retry,
  }
}

export type T3SessionSource = ReturnType<typeof createT3SessionSource>
