#!/usr/bin/env bun
import { $ } from "bun"
import { chmod, copyFile, cp, mkdir, rm } from "node:fs/promises"
import path from "node:path"

if (process.platform !== "linux" || process.arch !== "x64")
  throw new Error("The ScriptC terminal target currently requires Linux x64 glibc")

process.chdir(path.resolve(import.meta.dir, ".."))
const tools = "script/scriptc"
const host = path.join(tools, "node_modules/opencode-host")
const output = "dist/compare-scriptc/opencode-scriptc"
await $`npm ci --prefix ${tools} --ignore-scripts --no-fund --no-audit`
await $`bun run script/build-node.ts --scriptc --skip-web-ui --skip-install`

// Package the complete Vite output as a Node island. A relative island entry
// only follows static imports, missing OpenTUI's runtime-selected native files.
await cp("dist-node", host, { recursive: true })
await Bun.write(
  path.join(host, "package.json"),
  JSON.stringify({ name: "opencode-host", version: "1.0.0", main: "index.cjs" }),
)
for (const file of ["index.cjs", "ffi.cjs"]) await copyFile(path.join(tools, file), path.join(host, file))
await copyFile(
  path.join(tools, "node_modules/@koromix/koffi-linux-x64/linux_x64/koffi.node"),
  path.join(host, "koffi.node"),
)

await mkdir(path.dirname(output), { recursive: true })
await rm(output + ".libnode", { recursive: true, force: true })
await $`${tools}/node_modules/.bin/scriptc build ${tools}/main.ts --libnode=beside --no-keep-llvm --strip -o ${output}`
// ScriptC writes package contents as regular, non-executable files.
const assets = path.join(output + ".libnode", "modules/packages/cli", host, "assets")
for (const file of ["ripgrep/rg", "opencode-pty/opencode-pty"]) await chmod(path.join(assets, file), 0o755)
await $`./${output} --version`
