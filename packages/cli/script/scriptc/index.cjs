const { registerHooks } = require("node:module")
const { pathToFileURL } = require("node:url")

// The island shares the executable's PID, argv, terminal and event loop.
// Only OpenTUI in our bundle should see the Node 24 adapter.
exports.run = async function (asciiWidth, isCacheable, isJsonContentType, matchesIfNoneMatch, mergeVary) {
  exports.native = { asciiWidth, isCacheable, isJsonContentType, matchesIfNoneMatch, mergeVary }
  const bundle = pathToFileURL(require.resolve("./opencode.mjs")).href
  const ffi = pathToFileURL(require.resolve("./ffi.cjs")).href
  registerHooks({
    resolve(id, context, next) {
      if (id === "node:ffi" && context.parentURL === bundle) return { url: ffi, shortCircuit: true }
      return next(id, context)
    },
  })
  await import("./opencode.mjs")
}
