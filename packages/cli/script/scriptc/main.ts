import { requireModule } from "@scriptc/node"
import {
  isCacheable,
  isJsonContentType,
  matchesIfNoneMatch,
  mergeVary,
} from "../../../server/src/middleware/etag-headers"

// A printable ASCII character always occupies one cell. Leave ANSI escapes,
// controls, emoji, combining marks and wide characters to the regular renderer.
function asciiWidth(text: string) {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 32 || code > 126) return -1
  }
  return text.length
}

const host = requireModule<{
  run: (
    width: typeof asciiWidth,
    cacheable: typeof isCacheable,
    json: typeof isJsonContentType,
    matches: typeof matchesIfNoneMatch,
    vary: typeof mergeVary,
  ) => Promise<void>
}>("opencode-host")

await host.run(asciiWidth, isCacheable, isJsonContentType, matchesIfNoneMatch, mergeVary)
