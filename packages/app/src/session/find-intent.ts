import { createSignal } from "solid-js"

/** A row can ask for Find only after its session screen mounts, so the request survives the route transition. */
const [intent, setIntent] = createSignal<{ server: string; sessionID: string }>()

export const findInThread = {
  intent,
  request: (next: { server: string; sessionID: string }) => setIntent(next),
  clear: () => setIntent(undefined),
}
