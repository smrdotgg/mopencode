import { createStore, produce } from "solid-js/store"
import { createSimpleContext } from "./helper"
import { batch, createEffect, createMemo, on } from "solid-js"
import { DEFAULT_SHELVES, type SessionSidebarMeta, type SessionSidebarShelves } from "../session-sidebar"
import { useSync } from "./sync"
import { useEvent } from "./event"
import path from "path"
import { useTuiPaths } from "./runtime"
import { useArgs } from "./args"
import { useSDK } from "./sdk"
import { RGBA } from "@opentui/core"
import { readJson, writeJsonAtomic } from "../util/persistence"
import { useTheme } from "./theme"
import { useToast } from "../ui/toast"
import { useRoute } from "./route"
import { usePermission } from "./permission"

export type LocalTheme = {
  secondary: RGBA
  accent: RGBA
  success: RGBA
  warning: RGBA
  primary: RGBA
  error: RGBA
  info: RGBA
}

export function parseModel(model: string) {
  const [providerID, ...rest] = model.split("/")
  return {
    providerID: providerID,
    modelID: rest.join("/"),
  }
}

export function recentModels(
  model: { providerID: string; modelID: string },
  recent: { providerID: string; modelID: string }[],
) {
  const seen = new Set<string>()
  return [model, ...recent]
    .filter((item) => {
      const key = `${item.providerID}/${item.modelID}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .slice(0, 10)
    .map((item) => ({ providerID: item.providerID, modelID: item.modelID }))
}

export const { use: useLocal, provider: LocalProvider } = createSimpleContext({
  name: "Local",
  init: () => {
    const sync = useSync()
    const sdk = useSDK()
    const toast = useToast()
    const theme = useTheme().theme
    const route = useRoute()
    const paths = useTuiPaths()
    const args = useArgs()
    const event = useEvent()
    const permission = usePermission()

    function isModelValid(model: { providerID: string; modelID: string }) {
      const provider = sync.data.provider.find((item) => item.id === model.providerID)
      return !!provider?.models[model.modelID]
    }

    function getFirstValidModel(...modelFns: (() => { providerID: string; modelID: string } | undefined)[]) {
      for (const modelFn of modelFns) {
        const model = modelFn()
        if (!model) continue
        if (isModelValid(model)) return model
      }
    }

    function createAgent() {
      const agents = createMemo(() => sync.data.agent.filter((agent) => agent.mode !== "subagent" && !agent.hidden))
      const visibleAgents = createMemo(() => sync.data.agent.filter((agent) => !agent.hidden))
      const [agentStore, setAgentStore] = createStore({
        current: undefined as string | undefined,
      })
      const colors = createMemo(() => [
        theme.secondary,
        theme.accent,
        theme.success,
        theme.warning,
        theme.primary,
        theme.error,
        theme.info,
      ])
      return {
        list() {
          return agents()
        },
        current() {
          return agents().find((x) => x.name === agentStore.current) ?? agents().at(0)
        },
        set(name: string) {
          if (!agents().some((x) => x.name === name))
            return toast.show({
              variant: "warning",
              message: `Agent not found: ${name}`,
              duration: 3000,
            })
          setAgentStore("current", name)
        },
        move(direction: 1 | -1) {
          batch(() => {
            const current = this.current()
            if (!current) return
            let next = agents().findIndex((x) => x.name === current.name) + direction
            if (next < 0) next = agents().length - 1
            if (next >= agents().length) next = 0
            const value = agents()[next]
            setAgentStore("current", value.name)
          })
        },
        color(name: string) {
          const index = visibleAgents().findIndex((x) => x.name === name)
          if (index === -1) return colors()[0]
          const agent = visibleAgents()[index]

          if (agent?.color) {
            const color = agent.color
            if (color.startsWith("#")) return RGBA.fromHex(color)
            // already validated by config, just satisfying TS here
            return theme[color as keyof typeof theme] as RGBA
          }
          return colors()[index % colors().length]
        },
      }
    }

    const agent = createAgent()

    function createModel() {
      const [modelStore, setModelStore] = createStore<{
        ready: boolean
        model: Record<
          string,
          {
            providerID: string
            modelID: string
          }
        >
        recent: {
          providerID: string
          modelID: string
        }[]
        favorite: {
          providerID: string
          modelID: string
        }[]
        variant: Record<string, string | undefined>
      }>({
        ready: false,
        model: {},
        recent: [],
        favorite: [],
        variant: {},
      })

      const filePath = path.join(paths.state, "model.json")
      const state = {
        pending: false,
      }

      function save() {
        if (!modelStore.ready) {
          state.pending = true
          return
        }
        state.pending = false
        void writeJsonAtomic(filePath, {
          recent: modelStore.recent,
          favorite: modelStore.favorite,
          variant: modelStore.variant,
        })
      }

      readJson<unknown>(filePath)
        .then((x) => {
          if (!x || typeof x !== "object") return
          const value = x as Record<string, unknown>
          if (Array.isArray(value.recent)) setModelStore("recent", value.recent)
          if (Array.isArray(value.favorite)) setModelStore("favorite", value.favorite)
          if (typeof value.variant === "object" && value.variant !== null)
            setModelStore("variant", value.variant as Record<string, string | undefined>)
        })
        .catch(() => {})
        .finally(() => {
          setModelStore("ready", true)
          if (state.pending) save()
        })

      const fallbackModel = createMemo(() => {
        if (args.model) {
          const { providerID, modelID } = parseModel(args.model)
          if (isModelValid({ providerID, modelID })) {
            return {
              providerID,
              modelID,
            }
          }
        }

        if (sync.data.config.model) {
          const { providerID, modelID } = parseModel(sync.data.config.model)
          if (isModelValid({ providerID, modelID })) {
            return {
              providerID,
              modelID,
            }
          }
        }

        for (const item of modelStore.recent) {
          if (isModelValid(item)) {
            return item
          }
        }

        const provider = sync.data.provider[0]
        if (!provider) return undefined
        const defaultModel = sync.data.provider_default[provider.id]
        const firstModel = Object.values(provider.models)[0]
        const model = defaultModel ?? firstModel?.id
        if (!model) return undefined
        return {
          providerID: provider.id,
          modelID: model,
        }
      })

      const currentModel = createMemo(() => {
        const a = agent.current()
        return (
          getFirstValidModel(
            () => a && modelStore.model[a.name],
            () => a && a.model,
            fallbackModel,
          ) ?? undefined
        )
      })

      return {
        current: currentModel,
        get ready() {
          return modelStore.ready
        },
        recent() {
          return modelStore.recent
        },
        favorite() {
          return modelStore.favorite
        },
        parsed: createMemo(() => {
          const value = currentModel()
          if (!value) {
            return {
              provider: "Connect a provider",
              model: "No provider selected",
              reasoning: false,
            }
          }
          const provider = sync.data.provider.find((item) => item.id === value.providerID)
          const info = provider?.models[value.modelID]
          return {
            provider: provider?.name ?? value.providerID,
            model: info?.name ?? value.modelID,
            reasoning: info?.capabilities?.reasoning ?? false,
          }
        }),
        cycle(direction: 1 | -1) {
          const current = currentModel()
          if (!current) return
          const recent = modelStore.recent
          const index = recent.findIndex((x) => x.providerID === current.providerID && x.modelID === current.modelID)
          if (index === -1) return
          let next = index + direction
          if (next < 0) next = recent.length - 1
          if (next >= recent.length) next = 0
          const val = recent[next]
          if (!val) return
          const a = agent.current()
          if (!a) return
          setModelStore("model", a.name, { ...val })
        },
        cycleFavorite(direction: 1 | -1) {
          const favorites = modelStore.favorite.filter((item) => isModelValid(item))
          if (!favorites.length) {
            toast.show({
              variant: "info",
              message: "Add a favorite model to use this shortcut",
              duration: 3000,
            })
            return
          }
          const current = currentModel()
          let index = -1
          if (current) {
            index = favorites.findIndex((x) => x.providerID === current.providerID && x.modelID === current.modelID)
          }
          if (index === -1) {
            index = direction === 1 ? 0 : favorites.length - 1
          } else {
            index += direction
            if (index < 0) index = favorites.length - 1
            if (index >= favorites.length) index = 0
          }
          const next = favorites[index]
          if (!next) return
          const a = agent.current()
          if (!a) return
          setModelStore("model", a.name, { ...next })
          setModelStore("recent", recentModels(next, modelStore.recent))
          save()
        },
        set(model: { providerID: string; modelID: string }, options?: { recent?: boolean }) {
          batch(() => {
            if (!isModelValid(model)) {
              toast.show({
                message: `Model ${model.providerID}/${model.modelID} is not valid`,
                variant: "warning",
                duration: 3000,
              })
              return
            }
            const a = agent.current()
            if (!a) return
            setModelStore("model", a.name, model)
            if (options?.recent) {
              setModelStore("recent", recentModels(model, modelStore.recent))
              save()
            }
          })
        },
        toggleFavorite(model: { providerID: string; modelID: string }) {
          batch(() => {
            if (!isModelValid(model)) {
              toast.show({
                message: `Model ${model.providerID}/${model.modelID} is not valid`,
                variant: "warning",
                duration: 3000,
              })
              return
            }
            const exists = modelStore.favorite.some(
              (x) => x.providerID === model.providerID && x.modelID === model.modelID,
            )
            const next = exists
              ? modelStore.favorite.filter((x) => x.providerID !== model.providerID || x.modelID !== model.modelID)
              : [model, ...modelStore.favorite]
            setModelStore(
              "favorite",
              next.map((x) => ({ providerID: x.providerID, modelID: x.modelID })),
            )
            save()
          })
        },
        variant: {
          selected() {
            const m = currentModel()
            if (!m) return undefined
            const key = `${m.providerID}/${m.modelID}`
            return modelStore.variant[key]
          },
          current() {
            const v = this.selected()
            if (!v) return undefined
            if (!this.list().includes(v)) return undefined
            return v
          },
          list() {
            const m = currentModel()
            if (!m) return []
            const provider = sync.data.provider.find((item) => item.id === m.providerID)
            const info = provider?.models[m.modelID]
            if (!info?.variants) return []
            return Object.keys(info.variants)
          },
          set(value: string | undefined) {
            const m = currentModel()
            if (!m) return
            const key = `${m.providerID}/${m.modelID}`
            setModelStore("variant", key, value ?? "default")
            save()
          },
          cycle() {
            const variants = this.list()
            if (variants.length === 0) return
            const current = this.current()
            if (!current) {
              this.set(variants[0])
              return
            }
            const index = variants.indexOf(current)
            if (index === -1 || index === variants.length - 1) {
              this.set(undefined)
              return
            }
            this.set(variants[index + 1])
          },
        },
      }
    }

    const model = createModel()

    function createSession() {
      type Snooze = { until: number; at: number; questions?: string[] }
      const [sessionStore, setSessionStore] = createStore<{
        ready: boolean
        pinned: string[]
        snoozed: Record<string, Snooze>
        visited: Record<string, number>
        completed: Record<string, number>
        failed: Record<string, number>
        shelves: SessionSidebarShelves
      }>({
        ready: false,
        pinned: [],
        snoozed: {},
        visited: {},
        completed: {},
        failed: {},
        shelves: { ...DEFAULT_SHELVES },
      })

      const filePath = path.join(paths.state, "session.json")
      const state = {
        pending: false,
      }

      function save() {
        if (!sessionStore.ready) {
          state.pending = true
          return
        }
        state.pending = false
        void writeJsonAtomic(filePath, {
          pinned: sessionStore.pinned,
          snoozed: sessionStore.snoozed,
          visited: sessionStore.visited,
          completed: sessionStore.completed,
          failed: sessionStore.failed,
          shelves: sessionStore.shelves,
        })
      }

      function numbers(input: unknown) {
        if (!input || typeof input !== "object" || Array.isArray(input)) return {}
        return Object.fromEntries(
          Object.entries(input).filter((entry): entry is [string, number] => typeof entry[1] === "number"),
        )
      }

      function snoozes(input: unknown) {
        if (!input || typeof input !== "object" || Array.isArray(input)) return {}
        return Object.fromEntries(
          Object.entries(input).flatMap(([id, value]) => {
            if (!value || typeof value !== "object") return []
            const until = (value as Record<string, unknown>).until
            const at = (value as Record<string, unknown>).at
            const questions = (value as Record<string, unknown>).questions
            if (typeof until !== "number" || typeof at !== "number") return []
            return [
              [
                id,
                {
                  until,
                  at,
                  questions: Array.isArray(questions)
                    ? questions.filter((item): item is string => typeof item === "string")
                    : undefined,
                },
              ],
            ]
          }),
        )
      }

      readJson<unknown>(filePath)
        .then((x) => {
          if (!x || typeof x !== "object") return
          const data = x as Record<string, unknown>
          if (Array.isArray(data.pinned))
            setSessionStore(
              "pinned",
              data.pinned.filter((item): item is string => typeof item === "string"),
            )
          setSessionStore("snoozed", snoozes(data.snoozed))
          setSessionStore("visited", numbers(data.visited))
          setSessionStore("completed", numbers(data.completed))
          setSessionStore("failed", numbers(data.failed))
          if (data.shelves && typeof data.shelves === "object")
            setSessionStore("shelves", {
              working: Boolean((data.shelves as Record<string, unknown>).working),
              snoozed: Boolean((data.shelves as Record<string, unknown>).snoozed),
              settled: Boolean((data.shelves as Record<string, unknown>).settled),
            })
        })
        .catch(() => {})
        .finally(() => {
          setSessionStore("ready", true)
          if (state.pending) save()
        })

      const slots = createMemo(() => {
        const existing = new Set(sync.data.session.filter((x) => x.parentID === undefined).map((x) => x.id))
        return sessionStore.pinned.filter((id) => existing.has(id)).slice(0, 9)
      })

      function prune(sessionID: string) {
        batch(() => {
          if (sessionStore.pinned.includes(sessionID)) {
            setSessionStore(
              "pinned",
              sessionStore.pinned.filter((x) => x !== sessionID),
            )
          }
          setSessionStore("snoozed", produce((draft) => delete draft[sessionID]))
          setSessionStore("visited", produce((draft) => delete draft[sessionID]))
          setSessionStore("completed", produce((draft) => delete draft[sessionID]))
          setSessionStore("failed", produce((draft) => delete draft[sessionID]))
          save()
        })
      }

      function isOpen(sessionID: string) {
        return route.data.type === "session" && route.data.sessionID === sessionID
      }

      function markVisited(sessionID: string, at = Date.now()) {
        batch(() => {
          if ((sessionStore.visited[sessionID] ?? 0) >= at) return
          setSessionStore("visited", sessionID, at)
          // Visiting after the wake time clears the Woke badge and drops the spent snooze.
          if ((sessionStore.snoozed[sessionID]?.until ?? Number.MAX_SAFE_INTEGER) <= at)
            setSessionStore("snoozed", produce((draft) => delete draft[sessionID]))
          save()
        })
      }

      event.on("session.deleted", (evt) => {
        prune(evt.properties.info.id)
      })

      event.on("session.status", (evt) => {
        if (evt.properties.status.type !== "idle") return
        const sessionID = evt.properties.sessionID
        batch(() => {
          setSessionStore("completed", sessionID, Date.now())
          setSessionStore("failed", produce((draft) => delete draft[sessionID]))
          if (isOpen(sessionID)) setSessionStore("visited", sessionID, Date.now())
          save()
        })
      })

      event.on("session.error", (evt) => {
        const sessionID = evt.properties.sessionID
        if (!sessionID) return
        const error = evt.properties.error
        if (error && typeof error === "object" && "name" in error && error.name === "MessageAbortedError") return
        batch(() => {
          setSessionStore("failed", sessionID, Date.now())
          if (isOpen(sessionID)) setSessionStore("visited", sessionID, Date.now())
          save()
        })
      })

      // T3 advances a visit watermark while the thread is on screen, so a run the
      // user watches never leaves a Done badge behind. `on` keeps the watermark
      // write out of the effect's dependency graph, which would otherwise loop.
      createEffect(
        on(
          () => {
            const data = route.data
            if (data.type !== "session") return
            const session = sync.data.session.find((item) => item.id === data.sessionID)
            return { sessionID: data.sessionID, updated: session?.time.updated ?? 0 }
          },
          (value) => {
            if (!value) return
            markVisited(value.sessionID, Math.max(Date.now(), value.updated))
          },
          { defer: true },
        ),
      )

      return {
        get ready() {
          return sessionStore.ready
        },
        pinned() {
          return sessionStore.pinned
        },
        slots,
        isPinned(sessionID: string) {
          return sessionStore.pinned.includes(sessionID)
        },
        meta(sessionID: string): SessionSidebarMeta {
          return {
            snoozedUntil: sessionStore.snoozed[sessionID]?.until,
            snoozedAt: sessionStore.snoozed[sessionID]?.at,
            snoozedQuestions: sessionStore.snoozed[sessionID]?.questions,
            visitedAt: sessionStore.visited[sessionID],
            completedAt: sessionStore.completed[sessionID],
            failedAt: sessionStore.failed[sessionID],
          }
        },
        shelves() {
          return sessionStore.shelves
        },
        tracked() {
          return Object.keys(sessionStore.snoozed)
        },
        toggleShelf(shelf: keyof SessionSidebarShelves) {
          batch(() => {
            setSessionStore("shelves", shelf, !sessionStore.shelves[shelf])
            save()
          })
        },
        markVisited,
        markUnread(sessionID: string) {
          const completedAt = sessionStore.completed[sessionID]
          if (completedAt === undefined) return
          batch(() => {
            setSessionStore("visited", sessionID, completedAt - 1)
            save()
          })
        },
        snooze(sessionID: string, until: number) {
          const questions = (sync.data.question[sessionID] ?? []).map((item) => item.id)
          batch(() => {
            setSessionStore("snoozed", sessionID, { until, at: Date.now(), questions })
            save()
          })
        },
        wake(sessionID: string) {
          batch(() => {
            setSessionStore("snoozed", produce((draft) => delete draft[sessionID]))
            setSessionStore("visited", sessionID, Date.now())
            save()
          })
        },
        togglePin(sessionID: string) {
          batch(() => {
            const exists = sessionStore.pinned.includes(sessionID)
            const next = exists
              ? sessionStore.pinned.filter((x) => x !== sessionID)
              : [...sessionStore.pinned, sessionID]
            setSessionStore("pinned", next)
            save()
          })
        },
        movePin(sessionID: string, direction: -1 | 1) {
          const index = sessionStore.pinned.indexOf(sessionID)
          const target = index + direction
          if (index === -1 || target < 0 || target >= sessionStore.pinned.length) return
          batch(() => {
            setSessionStore(
              "pinned",
              produce((draft) => {
                const [item] = draft.splice(index, 1)
                draft.splice(target, 0, item)
              }),
            )
            save()
          })
        },
        quickSwitch(slot: number) {
          const target = slots()[slot - 1]
          if (!target) return
          if (route.data.type === "session" && route.data.sessionID === target) return
          route.navigate({ type: "session", sessionID: target })
        },
      }
    }

    const session = createSession()

    const mcp = {
      isEnabled(name: string) {
        const status = sync.data.mcp[name]
        return status?.status === "connected"
      },
      async toggle(name: string) {
        const status = sync.data.mcp[name]
        if (status?.status === "connected") {
          // Disable: disconnect the MCP
          await sdk.client.mcp.disconnect({ name })
        } else {
          // Enable/Retry: connect the MCP (handles disabled, failed, and other states)
          await sdk.client.mcp.connect({ name })
        }
      },
    }

    createEffect(() => {
      const value = agent.current()
      if (!value?.model) return
      if (isModelValid(value.model)) return
      toast.show({
        variant: "warning",
        message: `Agent ${value.name}'s configured model ${value.model.providerID}/${value.model.modelID} is not valid`,
        duration: 3000,
      })
    })

    const result = {
      model,
      agent,
      mcp,
      session,
      permission,
    }
    return result
  },
})
