import { DialogSelect } from "../ui/dialog-select"
import { useClipboard } from "../context/clipboard"
import { useToast } from "../ui/toast"

export function DialogSessionCopy(props: { sessionID: string; directory: string; onDone: () => void }) {
  const clipboard = useClipboard()
  const toast = useToast()

  async function copy(label: string, value: string) {
    try {
      await clipboard.write(value)
      toast.show({ variant: "info", message: `Copied session ${label}` })
      props.onDone()
    } catch (error) {
      toast.error(error)
    }
  }

  return (
    <DialogSelect
      title="Copy session"
      options={[
        {
          title: "Path",
          footer: props.directory,
          value: "path",
        },
        {
          title: "Session ID",
          footer: props.sessionID,
          value: "id",
        },
      ]}
      onSelect={(option) => {
        if (option.value === "path") {
          void copy("path", props.directory)
          return
        }
        void copy("ID", props.sessionID)
      }}
    />
  )
}
