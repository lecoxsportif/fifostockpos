import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// actionlint is pinned in one local composite action and run by one ci.yml job (issue #93).
// Read as text, like deploy-workflow.test.ts: there is no YAML parser in the repo.

const root = resolve(__dirname, "..");
const workflowDir = resolve(root, ".github/workflows");
const action = readFileSync(
  resolve(root, ".github/actions/install-actionlint/action.yml"),
  "utf8",
);
const workflows = readdirSync(workflowDir)
  .filter((f) => /\.ya?ml$/.test(f))
  .map((f) => readFileSync(resolve(workflowDir, f), "utf8"));
const ci = readFileSync(resolve(workflowDir, "ci.yml"), "utf8");

const lines = ci.split(/\r?\n/);
const jobs: Record<string, string> = {};
let current = "";
for (const line of lines.slice(lines.indexOf("jobs:") + 1)) {
  const m = /^ {2}([a-z][\w-]*):\s*$/.exec(line);
  if (m) current = m[1]!;
  if (current) jobs[current] = (jobs[current] ?? "") + line + "\n";
}
const code = (t: string) =>
  t
    .split(/\r?\n/)
    .filter((l) => !/^\s*#/.test(l))
    .join("\n");

describe("install-actionlint action", () => {
  it("pins an exact version and a SHA-256, and checks the download", () => {
    expect(action).toMatch(/ACTIONLINT_VERSION: "\d+\.\d+\.\d+"/);
    expect(action).toMatch(/ACTIONLINT_SHA256: "[0-9a-f]{64}"/);
    expect(action).toContain("sha256sum --check");
  });

  it("saves the tarball under its release name so the log shows <name>: OK", () => {
    const name = "actionlint_${ACTIONLINT_VERSION}_linux_amd64.tar.gz";
    expect(action).toContain(`curl -fsSL -o "${name}"`);
    expect(action).toContain(`${name}" | sha256sum --check -`);
    expect(action).not.toMatch(/actionlint\.tar\.gz/);
    // the check comes before extraction
    expect(action.indexOf("sha256sum --check")).toBeLessThan(
      action.indexOf("tar -xzf"),
    );
  });

  it("prints the installed version in a step after the install", () => {
    expect(action).toMatch(/^ {6}run: actionlint -version$/m);
    expect(action.indexOf("tar -xzf")).toBeLessThan(
      action.indexOf("actionlint -version"),
    );
  });

  it("is the only place the version and checksum appear", () => {
    const version = /ACTIONLINT_VERSION: "(\d+\.\d+\.\d+)"/.exec(action)![1]!;
    const sha = /ACTIONLINT_SHA256: "([0-9a-f]{64})"/.exec(action)![1]!;
    for (const w of workflows) {
      expect(w).not.toMatch(/ACTIONLINT_(VERSION|SHA256)/);
      expect(w).not.toContain(sha);
      expect(w).not.toContain(version);
    }
  });
});

describe("ci.yml actionlint job", () => {
  const job = jobs.actionlint ?? "";

  it("exists, is named actionlint, and runs the local action then actionlint", () => {
    expect(job).not.toBe("");
    expect(job).toMatch(/^ {4}name: actionlint$/m);
    expect(job).toMatch(/^ {4}runs-on: ubuntu-latest$/m);
    expect(job).toContain("uses: ./.github/actions/install-actionlint");
    expect(job).toMatch(/^ {8}run: actionlint$/m);
    expect(job.indexOf("install-actionlint")).toBeLessThan(
      job.indexOf("run: actionlint"),
    );
  });

  it("runs on every push and pull request: no needs, if or path filter", () => {
    expect(code(job)).not.toMatch(/^\s*(needs|if):/m);
    expect(code(ci)).not.toMatch(/paths(-ignore)?:/);
  });

  it("has a timeout and read-only permissions", () => {
    expect(job).toMatch(/^ {4}timeout-minutes: \d+$/m);
    expect(job).toMatch(/^ {4}permissions:\n {6}contents: read$/m);
  });
});
