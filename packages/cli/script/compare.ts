#!/usr/bin/env bun
import { $ } from "bun"
import { copyFile, cp, mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import pkg from "../package.json"

process.chdir(path.resolve(import.meta.dir, ".."))
if (process.platform !== "linux" || process.arch !== "x64") throw new Error("Comparison builds require Linux x64")
if (process.env.OPENCODE_TARGET || process.env.BUN_COMPILE_RELEASE)
  throw new Error("Unset OPENCODE_TARGET and BUN_COMPILE_RELEASE to build both executables for this host")

// Pin the same version and storage channel even across a minute boundary.
process.env.OPENCODE_CHANNEL = "compare"
process.env.OPENCODE_VERSION = "0.0.0-compare-" + pkg.version
const dir = "dist/compare"
await mkdir(dir, { recursive: true })
await $`bun run build:bun-compile`
await $`bun run build:scriptc`

const bun = "dist/compare-bun/cli-linux-x64/bin"
const scriptc = "dist/compare-scriptc"
await copyFile(path.join(bun, "opencode"), path.join(bun, "opencode-bun"))
await $`./${bun}/opencode-bun --version`
await copyFile("script/scriptc/KOFFI-LICENSE", path.join(scriptc, "KOFFI-LICENSE"))
await cp("script/scriptc/node_modules/@scriptc/runtime-linux-x64-gnu/artifacts/licenses", path.join(scriptc, "licenses"), {
  recursive: true,
})
for (const file of ["SCRIPTC_LICENSE", "THIRD_PARTY_NOTICES"])
  await copyFile(
    path.join("script/scriptc/node_modules/@scriptc/libnode-linux-x64-gnu", file),
    path.join(scriptc, file),
  )

const archives: string[] = []
for (const [name, source, files] of [
  ["bun-compile", bun, ["opencode-bun"]],
  [
    "scriptc",
    scriptc,
    [
      "opencode-scriptc",
      "opencode-scriptc.libnode",
      "KOFFI-LICENSE",
      "licenses",
      "SCRIPTC_LICENSE",
      "THIRD_PARTY_NOTICES",
    ],
  ],
] as const) {
  const archive = `opencode-${name}-linux-x64.tar.gz`
  await copyFile("../../LICENSE", path.join(source, "LICENSE"))
  await $`tar -czf ${dir}/${archive} -C ${source} LICENSE ${files}`
  archives.push(archive)
}
const sums = await $`sha256sum ${archives}`.cwd(dir).text()
await writeFile(path.join(dir, "SHA256SUMS"), sums)
console.log(sums)
