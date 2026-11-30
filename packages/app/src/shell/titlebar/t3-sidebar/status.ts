import { projectSettingsKey, useSettings } from "@/settings/model"
import { sessionBusy, sessionRequests, type SessionRequests } from "@/shell/layout/project-avatar-state"
import type { T3Status } from "./model"
import type { T3Entry } from "./source"

export type T3SessionStatus = {
  status: T3Status
  requests: SessionRequests
}

/**
 * T3's row status from native OpenCode state: a request for the user first,
 * then a running family, then an unread completion or failure. A viewed
 * failure settles back to ready, like T3's `resolveSidebarRowStatus`.
 */
export function useT3Status() {
  const settings = useSettings()

  return (entry: T3Entry): T3SessionStatus => {
    const autoApprove = settings.permissions.autoApproves(
      projectSettingsKey(entry.ctx.sdk.scope, entry.session.projectID),
    )

    const requests = sessionRequests(entry.ctx, entry.session.id, true, autoApprove)

    if (requests.permission) return { status: "approval", requests }

    if (requests.form) return { status: "input", requests }

    const data = entry.ctx.data

    const busy = [...new Set([entry.session.id, ...data.session.family(entry.session.id)])].some((id) =>
      sessionBusy(data, id),
    )

    if (busy) return { status: "working", requests }

    if (!entry.ctx.notification.session.unread(entry.session.id, entry.session)) {
      return { status: "ready", requests }
    }

    return { status: entry.session.outcome === "failed" ? "failed" : "done", requests }
  }
}
