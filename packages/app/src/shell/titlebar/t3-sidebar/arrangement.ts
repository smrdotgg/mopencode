import type { T3Snooze } from "./model"

export type T3PinArrangement = { pinned: boolean; pinIndex: number }

export type T3LocalArrangement = {
  activeOrderKey?: string
  unsettledAt?: number
  snooze?: T3Snooze
  wokeAt?: number
}

/** A session's complete sidebar arrangement, so one Undo restores more than its section. */
export type T3Arrangement = {
  pin: T3PinArrangement
  local: T3LocalArrangement
}
