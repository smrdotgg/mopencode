import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"

type Step = {
  readonly name?: string
  readonly run?: string
  readonly uses?: string
  readonly with?: Record<string, unknown>
  readonly if?: string
}
type Job = {
  readonly needs?: ReadonlyArray<string>
  readonly if?: string
  readonly uses?: string
  readonly with?: Record<string, unknown>
  readonly steps?: ReadonlyArray<Step>
}
type Trigger = {
  readonly inputs?: Record<string, unknown>
  readonly workflows?: ReadonlyArray<string>
  readonly types?: ReadonlyArray<string>
  readonly branches?: ReadonlyArray<string>
}
type Workflow = {
  readonly on?: Record<string, Trigger>
  readonly jobs: Record<string, Job>
  readonly permissions?: Record<string, string>
  readonly concurrency?: { readonly group?: string }
}

const workflows = path.resolve(import.meta.dir, "../../../.github/workflows")
const read = (name: string) => readFileSync(path.join(workflows, name), "utf8")
const parse = (name: string) => Bun.YAML.parse(read(name)) as Workflow

function step(job: Job, name: string) {
  const found = job.steps?.find((item) => item.name === name)
  if (!found) throw new Error(`Missing workflow step: ${name}`)
  return found
}

test("upstream sync merges with ancestry and dispatches the exact merged SHA", () => {
  const sync = parse("mopencode-upstream-sync.yml")
  expect(sync.permissions?.actions).toBe("write")
  const merge = step(sync.jobs.sync, "Merge validated update")
  expect(merge.run).toContain("gh pr merge")
  expect(merge.run).toContain("--merge")
  expect(merge.run).toContain("--auto")
  expect(merge.run).not.toContain("--squash")
  expect(merge.run).toContain("--match-head-commit")
  expect(merge.run).toContain("gh pr view")
  expect(merge.run).toContain("mergeCommit")
  expect(merge.run).toContain("git ls-remote origin")

  const dispatch = step(sync.jobs.sync, "Dispatch release for the merged dev head")
  expect(dispatch.if).toContain("steps.merge-pr.outputs.sha")
  expect(dispatch.run).toContain("gh workflow run mopencode-release.yml")
  expect(dispatch.run).toContain('--ref "$BASE_BRANCH"')
  expect(dispatch.run).toContain('-f head_sha="$MERGED_SHA"')
  expect(dispatch.run).toContain("automated=true")
})

test("release accepts an exact head SHA and only publishes after full validation", () => {
  const release = parse("mopencode-release.yml")
  expect(release.permissions?.checks).toBe("write")
  expect(release.on?.workflow_run?.workflows).toEqual(["check"])
  expect(release.on?.workflow_dispatch?.inputs).toHaveProperty("head_sha")
  expect(release.on?.workflow_dispatch?.inputs).toHaveProperty("automated")

  const resolve = step(release.jobs.plan, "Resolve release")
  expect(resolve.run).toContain("INPUT_SHA")
  expect(resolve.run).toContain("git rev-parse origin/dev")
  expect(resolve.run).toContain("gh release view")
  expect(resolve.run).toContain("already releases the validated dev head")

  const check = release.jobs["verify-check"]
  expect(check.uses).toBe("./.github/workflows/check.yml")
  expect(check.with?.ref).toContain("needs.plan.outputs.sha")
  const testGate = release.jobs["verify-test"]
  expect(testGate.uses).toBe("./.github/workflows/check-test.yml")
  expect(testGate.with?.ref).toContain("needs.plan.outputs.sha")
  expect(testGate.with?.release_gate).toBe(true)

  const publish = release.jobs.release
  expect(publish.needs).toEqual(["plan", "verify-check", "verify-test"])
  expect(publish.if).toContain("needs.verify-check.result == 'success'")
  expect(publish.if).toContain("needs.verify-test.result == 'success'")
})

test("fork validation falls back from unavailable Blacksmith runners", () => {
  const checkTest = parse("check-test.yml")
  for (const file of ["check.yml", "check-test.yml"]) {
    const lines = read(file).split("\n")
    for (const line of lines) {
      if (!line.includes("blacksmith-")) continue
      expect(line).toContain("github.repository == 'smrdotgg/mopencode'")
    }
  }
  expect(read("check.yml")).toContain("'ubuntu-24.04'")
  expect(read("check-test.yml")).toContain("'windows-latest'")
  expect(read("check-test.yml")).not.toContain("host: blacksmith-")
  const ripgrep = step(checkTest.jobs.unit, "Install ripgrep")
  expect(ripgrep.if).toContain("github.repository == 'smrdotgg/mopencode'")
  expect(ripgrep.run).toContain("apt-get install -y")
  expect(read("mopencode-release.yml")).not.toContain("runs-on: ubuntu-latest")
  expect(read("mopencode-release.yml")).toContain("runs-on: ubuntu-24.04")
})

test("reusable validation workflows do not share the caller's concurrency group", () => {
  const check = parse("check.yml")
  const checkTest = parse("check-test.yml")
  // In a reusable workflow github.workflow is the caller's name, so using it here made check
  // and check-test share `mopencode release-<run_id>` and cancel each other.
  expect(check.concurrency?.group).toContain("format('check-{0}'")
  expect(check.concurrency?.group).not.toContain("github.workflow")
  expect(checkTest.concurrency?.group).toContain("format('check-test-{0}'")
  expect(checkTest.concurrency?.group).not.toContain("github.workflow")
})

test("check and check-test accept an explicit release ref", () => {
  const check = parse("check.yml")
  expect(check.on?.workflow_call?.inputs).toHaveProperty("ref")
  const checkout = step(check.jobs.check, "Checkout repository")
  expect(checkout.with?.ref).toContain("inputs.ref")

  const checkTest = parse("check-test.yml")
  expect(checkTest.on?.workflow_call?.inputs).toHaveProperty("ref")
  expect(checkTest.on?.workflow_call?.inputs).toHaveProperty("release_gate")
  const checkouts = Object.values(checkTest.jobs).flatMap(
    (job) => job.steps?.filter((item) => item.uses?.startsWith("actions/checkout")) ?? [],
  )
  expect(checkouts.length).toBeGreaterThan(0)
  checkouts.forEach((checkout) => expect(checkout.with?.ref).toContain("inputs.ref"))
})

test("distribution scripts reference the fork binary", () => {
  const root = path.resolve(import.meta.dir, "../../..")
  const pack = readFileSync(path.join(root, "packages/cli/script/pack.ts"), "utf8")
  const pkg = readFileSync(path.join(root, "packages/cli/package.json"), "utf8")
  const dockerfile = readFileSync(path.join(root, "packages/cli/Dockerfile"), "utf8")
  const smoke = readFileSync(path.join(root, "packages/cli/script/service-smoke.ts"), "utf8")
  expect(pack).toContain('command: "mopencode"')
  expect(pack).toContain('binary: "mopencode"')
  expect(smoke).toContain('nodeBuild ? "opencode2-node" : "mopencode"')
  expect(pkg).toContain("dist/cli-linux-*-musl/bin/mopencode")
  expect(dockerfile).toContain("/bin/mopencode")
  expect(dockerfile).toContain('ENTRYPOINT ["mopencode"]')
})
