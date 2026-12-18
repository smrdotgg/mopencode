const koffi = require("./koffi.node")
// OpenTUI uses this subset of node:ffi. Koffi returns null for null pointers
// and numbers for small 64-bit integers, where Node always returns BigInt.
const types = {
  pointer: "void *",
  string: "str",
  i8: "int8_t",
  u8: "uint8_t",
  i16: "int16_t",
  u16: "uint16_t",
  i32: "int32_t",
  u32: "uint32_t",
  i64: "int64_t",
  u64: "uint64_t",
  f32: "float",
  f64: "double",
  char: "char",
  bool: "bool",
  void: "void",
}
function signature(def) {
  return [types[def.return], def.arguments.map((x) => types[x])]
}
module.exports = {
  suffix: "so",
  getRawPointer: (v) => koffi.address(new Uint8Array(v)),
  toArrayBuffer: (ptr, len) => koffi.view(ptr, len),
  dlopen(path, defs) {
    const handle = koffi.load(path)
    const functions = Object.fromEntries(
      Object.entries(defs).map(([name, def]) => {
        const f = handle.func(name, ...signature(def))
        if (def.return === "pointer") return [name, (...args) => f(...args) ?? 0n]
        if (def.return === "u64" || def.return === "i64") return [name, (...args) => BigInt(f(...args))]
        return [name, f]
      }),
    )
    return {
      functions,
      lib: {
        registerCallback(def, fn) {
          return koffi.register(fn, koffi.pointer(koffi.proto(...signature(def))))
        },
        unregisterCallback: koffi.unregister,
        close: () => handle.unload(),
      },
    }
  },
}
