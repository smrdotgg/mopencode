import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"

const workflows = path.resolve(import.meta.dir, "../../../.github/workflows")
const read = (name: string) => readFileSync(path.join(workflows, name), "utf8")

test("upstream sync keeps upstream ancestry with a merge commit and converges", () => {
  const workflow = read("mopencode-upstream-sync.yml")
  expect(workflow).toContain("--merge --auto")
  expect(workflow).not.toContain("--squash")
  expect(workflow).toContain("--match-head-commit")
  expect(workflow).toContain("Close a converged sync pull request")
  expect(workflow).toContain('behind == \'0\'')
})

test("distribution scripts reference the fork binary", () => {
  const root = path.resolve(import.meta.dir, "../../..")
  const pack = readFileSync(path.join(root, "packages/cli/script/pack.ts"), "utf8")
  const pkg = readFileSync(path.join(root, "packages/cli/package.json"), "utf8")
  const dockerfile = readFileSync(path.join(root, "packages/cli/Dockerfile"), "utf8")
  expect(pack).toContain('command: "mopencode"')
  expect(pack).toContain('binary: "mopencode"')
  expect(pkg).toContain("dist/cli-linux-*-musl/bin/mopencode")
  expect(dockerfile).toContain("/bin/mopencode")
  expect(dockerfile).toContain('ENTRYPOINT ["mopencode"]')
})

test("release builds only the validated dev head and publishes fork assets", () => {
  const workflow = read("mopencode-release.yml")
  expect(workflow).toContain('workflows: ["check"]')
  expect(workflow).toContain("workflow_run.head_sha")
  expect(workflow).toContain("Refuse to publish a stale dev head")
  expect(workflow).toContain("mopencode-manifest.json")
  expect(workflow).toContain("mopencode.exe")
  expect(workflow).toContain("-mopencode.")
  expect(workflow).toContain("--draft")
  expect(workflow).toContain("--latest")
})
