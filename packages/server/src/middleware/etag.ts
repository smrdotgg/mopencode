import { createHash } from "node:crypto"
import { Effect } from "effect"
import { HttpMiddleware, HttpServerRequest, HttpServerResponse } from "effect/http"
import { isCacheable, isJsonContentType, matchesIfNoneMatch, mergeVary } from "./etag-headers.js"

const MAX_ETAG_BYTES = 2 * 1024 * 1024
const NO_STORE = /(?:^|[\s,])no-store(?:$|[\s,=;])/i

/**
 * Adds weak `ETag` (`W/"<sha256-base64url>"`) and RFC 9110 weak `If-None-Match` (`304`) handling
 * for buffered JSON catalog `GET`/`HEAD` responses (`<= 2 MiB`). Place before
 * `HttpMiddleware.compression()` so validators hash uncompressed bytes and `304` skips compression.
 */
export const etagMiddleware = HttpMiddleware.make((app) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const response = yield* app
    if (request.method !== "GET" && request.method !== "HEAD") return response
    if (!isCacheable(request.url)) return response
    if (response.status !== 200) return response
    if (response.headers["etag"] !== undefined) return response
    if (response.headers["content-encoding"] !== undefined) return response
    const cacheControl = response.headers["cache-control"]
    if (cacheControl !== undefined && NO_STORE.test(cacheControl)) return response
    const body = response.body
    if (body._tag !== "Uint8Array") return response
    const contentType = response.headers["content-type"] ?? body.contentType
    if (!isJsonContentType(contentType)) return response
    if (body.contentLength !== undefined && body.contentLength > MAX_ETAG_BYTES) return response
    const bytes = body.body
    if (bytes.byteLength > MAX_ETAG_BYTES) return response

    const etag = `W/"${createHash("sha256").update(bytes).digest("base64url")}"`
    const headers = {
      etag,
      "cache-control": cacheControl ?? "no-cache",
      vary: mergeVary(response.headers["vary"]),
    }
    if (matchesIfNoneMatch(request.headers["if-none-match"], etag)) {
      return HttpServerResponse.empty({ status: 304, headers })
    }
    return HttpServerResponse.setHeaders(response, headers)
  }),
)
