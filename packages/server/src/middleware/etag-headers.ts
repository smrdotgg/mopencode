const VARY_HEADERS = ["Accept-Encoding", "Authorization", "X-OpenCode-Directory"] as const

const CACHEABLE_PATHS = new Set([
  "/api/config",
  "/api/config/shell",
  "/api/model",
  "/api/provider",
  "/api/agent",
  "/api/skill",
  "/api/project",
  "/api/location",
])

export function isCacheable(url: string) {
  const withoutOrigin = url.startsWith("/") ? url : url.replace(/^[^/]*\/\/[^/]*/, "")
  return CACHEABLE_PATHS.has(withoutOrigin.split(/[?#]/, 1)[0])
}

export function isJsonContentType(contentType: string | undefined) {
  if (contentType === undefined) return false
  const semi = contentType.indexOf(";")
  const media = (semi === -1 ? contentType : contentType.slice(0, semi)).trim().toLowerCase()
  return media === "application/json" || media.endsWith("+json")
}

function stripWeak(tag: string) {
  const trimmed = tag.trim()
  return trimmed.startsWith("W/") || trimmed.startsWith("w/") ? trimmed.slice(2) : trimmed
}

export function matchesIfNoneMatch(header: string | undefined, etag: string) {
  if (header === undefined) return false
  const trimmed = header.trim()
  if (trimmed === "*") return true
  const target = stripWeak(etag)
  let matched = false
  let i = 0
  while (i < trimmed.length) {
    while (i < trimmed.length && (trimmed[i] === " " || trimmed[i] === "\t" || trimmed[i] === ",")) i++
    if (i >= trimmed.length) break
    if ((trimmed[i] === "W" || trimmed[i] === "w") && trimmed[i + 1] === "/") i += 2
    if (trimmed[i] !== '"') return false
    const close = trimmed.indexOf('"', i + 1)
    if (close === -1) return false
    if (trimmed.slice(i, close + 1) === target) matched = true
    i = close + 1
    while (i < trimmed.length && (trimmed[i] === " " || trimmed[i] === "\t")) i++
    if (i < trimmed.length) {
      if (trimmed[i] !== ",") return false
      i++
    }
  }
  return matched
}

export function mergeVary(existing: string | undefined) {
  if (existing === undefined || existing.trim() === "") return VARY_HEADERS.join(", ")
  const tokens = existing
    .split(",")
    .map((token) => token.trim())
    .filter((token) => token.length > 0)
  const seen = new Set(tokens.map((token) => token.toLowerCase()))
  if (seen.has("*")) return "*"
  for (const header of VARY_HEADERS) {
    const lower = header.toLowerCase()
    if (!seen.has(lower)) {
      tokens.push(header)
      seen.add(lower)
    }
  }
  return tokens.join(", ")
}
