import { afterEach, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"

const root = path.resolve(import.meta.dir, "../../..")
const installer = path.join(root, "install")
const temporary = process.env.TMPDIR && existsSync(process.env.TMPDIR) ? process.env.TMPDIR : os.tmpdir()
const directories: string[] = []
const unix = process.platform === "win32" ? test.skip : test
const zipTest = process.platform !== "win32" && Bun.which("unzip") ? test : test.skip

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function fixture() {
  const directory = mkdtempSync(path.join(temporary, "mopencode-install-"))
  directories.push(directory)
  const home = path.join(directory, "home")
  const bin = path.join(directory, "bin")
  mkdirSync(home, { recursive: true })
  mkdirSync(bin, { recursive: true })
  writeExecutable(
    path.join(bin, "uname"),
    `#!/bin/sh
case "$1" in
  -s) echo "\${FAKE_UNAME_S:-Linux}" ;;
  -m) echo "x86_64" ;;
  *) exec /usr/bin/uname "$@" ;;
esac
`,
  )
  writeExecutable(
    path.join(bin, "curl"),
    `#!/bin/sh
out=""
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    *) shift ;;
  esac
done
if [ -n "$out" ]; then
  cp "$INSTALL_TEST_ARCHIVE" "$out"
else
  cat "$INSTALL_TEST_ARCHIVE"
fi
`,
  )
  writeExecutable(path.join(bin, "powershell.exe"), "#!/bin/sh\necho True\n")
  return { directory, home, bin }
}

function writeExecutable(file: string, contents: string) {
  writeFileSync(file, contents)
  chmodSync(file, 0o755)
}

function zip(files: Record<string, string>) {
  const locals: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const [name, value] of Object.entries(files)) {
    const data = Buffer.from(value)
    const filename = Buffer.from(name)
    const checksum = Bun.hash.crc32(data) >>> 0
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0x21, 12)
    local.writeUInt32LE(checksum, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(filename.length, 26)
    local.writeUInt16LE(0, 28)
    locals.push(local, filename, data)

    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(20, 4)
    entry.writeUInt16LE(20, 6)
    entry.writeUInt16LE(0, 8)
    entry.writeUInt16LE(0, 10)
    entry.writeUInt16LE(0, 12)
    entry.writeUInt16LE(0x21, 14)
    entry.writeUInt32LE(checksum, 16)
    entry.writeUInt32LE(data.length, 20)
    entry.writeUInt32LE(data.length, 24)
    entry.writeUInt16LE(filename.length, 28)
    entry.writeUInt16LE(0, 30)
    entry.writeUInt16LE(0, 32)
    entry.writeUInt16LE(0, 34)
    entry.writeUInt16LE(0, 36)
    entry.writeUInt32LE(0, 38)
    entry.writeUInt32LE(offset, 42)
    central.push(entry, filename)
    offset += local.length + filename.length + data.length
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 8)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}

function install(
  test: ReturnType<typeof fixture>,
  archive: Buffer | string,
  options: { args?: string[]; windows?: boolean; unzip?: boolean } = {},
) {
  const archivePath = path.join(test.directory, options.windows ? "mopencode-windows-x64.zip" : "mopencode-linux-x64.tar.gz")
  if (typeof archive === "string") writeFileSync(archivePath, archive)
  else writeFileSync(archivePath, archive)
  if (options.windows && options.unzip === false)
    writeExecutable(path.join(test.bin, "unzip"), "#!/bin/sh\nexit 1\n")
  const result = Bun.spawnSync(["bash", installer, ...(options.args ?? ["--version", "9.9.9", "--no-modify-path"])], {
    cwd: test.directory,
    env: {
      ...process.env,
      HOME: test.home,
      TMPDIR: test.directory,
      SHELL: "/bin/bash",
      VERSION: "",
      GITHUB_ACTIONS: "",
      FAKE_UNAME_S: options.windows ? "MINGW64_NT-10.0-22631" : "Linux",
      INSTALL_TEST_ARCHIVE: archivePath,
      PATH: `${test.bin}:${process.env.PATH ?? ""}`,
    },
    stdout: "pipe",
    stderr: "pipe",
  })
  return {
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
    installed: path.join(test.home, ".mopencode", "bin", options.windows ? "mopencode.exe" : "mopencode"),
  }
}

zipTest("windows installs the published .exe archive", () => {
  const test = fixture()
  const result = install(test, zip({ "mopencode.exe": "windows binary" }), { windows: true })
  expect(result.stderr).toBe("")
  expect(result.exitCode).toBe(0)
  expect(readFileSync(result.installed, "utf8")).toBe("windows binary")
  expect(existsSync(path.join(test.home, ".mopencode", "bin", "mopencode"))).toBe(false)
  expect(result.stdout).toContain("add")
  expect(result.stdout).toContain("to your user PATH")
})

zipTest("windows accepts the older extensionless archive member", () => {
  const test = fixture()
  const result = install(test, zip({ mopencode: "legacy windows binary" }), { windows: true })
  expect(result.stderr).toBe("")
  expect(result.exitCode).toBe(0)
  expect(readFileSync(result.installed, "utf8")).toBe("legacy windows binary")
})

unix("windows falls back to tar when unzip fails", () => {
  const test = fixture()
  const payload = path.join(test.directory, "payload")
  mkdirSync(payload)
  writeFileSync(path.join(payload, "mopencode.exe"), "fallback windows binary")
  const archive = path.join(test.directory, "fallback.tar.gz")
  const tar = Bun.spawnSync(["tar", "-czf", archive, "-C", payload, "mopencode.exe"])
  expect(tar.exitCode).toBe(0)
  const result = install(test, readFileSync(archive), { windows: true, unzip: false })
  expect(result.stderr).toBe("")
  expect(result.exitCode).toBe(0)
  expect(readFileSync(result.installed, "utf8")).toBe("fallback windows binary")
})

unix("windows --binary installs mopencode.exe", () => {
  const test = fixture()
  const binary = path.join(test.directory, "local-mopencode")
  writeFileSync(binary, "local windows binary")
  const result = install(test, "", { windows: true, args: ["--binary", binary, "--no-modify-path"] })
  expect(result.stderr).toBe("")
  expect(result.exitCode).toBe(0)
  expect(readFileSync(result.installed, "utf8")).toBe("local windows binary")
})

unix("unix installs the tar archive", () => {
  const test = fixture()
  const payload = path.join(test.directory, "payload")
  mkdirSync(payload)
  writeFileSync(path.join(payload, "mopencode"), "unix binary")
  const archive = path.join(test.directory, "unix.tar.gz")
  const tar = Bun.spawnSync(["tar", "-czf", archive, "-C", payload, "mopencode"])
  expect(tar.exitCode).toBe(0)
  const result = install(test, readFileSync(archive))
  expect(result.stderr).toBe("")
  expect(result.exitCode).toBe(0)
  expect(readFileSync(result.installed, "utf8")).toBe("unix binary")
})

unix("an archive without the expected binary fails before installing", () => {
  const test = fixture()
  const payload = path.join(test.directory, "payload")
  mkdirSync(payload)
  writeFileSync(path.join(payload, "README.txt"), "not a binary")
  const archive = path.join(test.directory, "invalid.tar.gz")
  const tar = Bun.spawnSync(["tar", "-czf", archive, "-C", payload, "README.txt"])
  expect(tar.exitCode).toBe(0)
  const result = install(test, readFileSync(archive), { windows: true })
  expect(result.exitCode).not.toBe(0)
  expect(result.stdout).toContain("does not contain mopencode.exe or mopencode")
  expect(existsSync(result.installed)).toBe(false)
})
