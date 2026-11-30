import { createMemo } from "solid-js"
import { useDialog } from "../ui/dialog"
import { DialogSelect } from "../ui/dialog-select"
import { DialogPrompt } from "../ui/dialog-prompt"
import { useLocal } from "../context/local"
import { useToast } from "../ui/toast"
import { parseCustomSnooze, snoozePresets } from "../session-sidebar"

export function DialogSessionSnooze(props: { sessionID: string; onDone?: () => void }) {
  const dialog = useDialog()
  const local = useLocal()
  const toast = useToast()

  const presets = createMemo(() => snoozePresets(Date.now()))

  function apply(until: number) {
    const snapshot = local.session.snapshot(props.sessionID)
    local.session.snooze(props.sessionID, until)
    toast.show({
      variant: "info",
      message: `Snoozed until ${new Date(until).toLocaleString()}`,
      action: {
        label: "undo",
        run: () => local.session.restore(props.sessionID, snapshot),
      },
    })
    if (props.onDone) {
      props.onDone()
      return
    }
    dialog.clear()
  }

  return (
    <DialogSelect
      title="Snooze session"
      options={[
        ...presets().map((preset) => ({
          title: preset.label,
          footer: preset.whenLabel,
          value: preset.id,
        })),
        {
          title: "Custom…",
          footer: "90m, 3h, 2d or YYYY-MM-DD HH:MM",
          value: "custom",
        },
      ]}
      onSelect={(option) => {
        if (option.value === "custom") {
          dialog.replace(() => (
            <DialogPrompt
              title="Snooze until"
              placeholder="e.g. 90m, 3h, 2d, 2026-05-15 09:00"
              onConfirm={(value) => {
                const until = parseCustomSnooze(value, Date.now())
                if (until === undefined) {
                  toast.show({ variant: "warning", message: "That snooze time is not in the future" })
                  return
                }
                apply(until)
              }}
            />
          ))
          return
        }
        const preset = presets().find((item) => item.id === option.value)
        if (preset) apply(preset.until)
      }}
    />
  )
}
