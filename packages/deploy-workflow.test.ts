import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Structural checks of .github/workflows/deploy-production.yml (issue #47). There is no YAML
// parser in the repo (no new dependency), so the file is read as text and cut into jobs at
// the two-space job keys. The real run on GitHub is the final proof; these tests keep the
// safety properties from being edited away by accident.

const root = resolve(__dirname, "..");
const read = (f: string) =>
  readFileSync(resolve(root, ".github/workflows", f), "utf8");
const deploy = read("deploy-production.yml");
const ci = read("ci.yml");

const lines = deploy.split(/\r?\n/);
const start = lines.indexOf("jobs:");
const jobs: Record<string, string> = {};
let current = "";
for (const line of lines.slice(start + 1)) {
  const m = /^ {2}([a-z][\w-]*):\s*$/.exec(line);
  if (m) current = m[1]!;
  if (current) jobs[current] = (jobs[current] ?? "") + line + "\n";
}
const header = lines.slice(0, start).join("\n");
// Everything except comments
const code = (t: string) =>
  t
    .split(/\r?\n/)
    .filter((l) => !/^\s*#/.test(l))
    .join("\n");

describe("deploy-production workflow", () => {
  it("has the four jobs", () => {
    expect(Object.keys(jobs)).toEqual([
      "ci",
      "test-db",
      "dry-run",
      "production",
    ]);
  });

  it("is triggered only by a push to master and a manual run", () => {
    const on = /^on:\n((?: {2}.*\n|\n)+)/m.exec(code(header) + "\n")![1]!;
    expect(on).toMatch(/^ {2}push:\n {4}branches: \[master\]$/m);
    expect(on).toMatch(/^ {2}workflow_dispatch:$/m);
    expect(on).not.toMatch(/pull_request|tags|schedule/);
  });

  it("runs the production job only for a push to master", () => {
    expect(jobs.production).toMatch(
      /if: github\.event_name == 'push' && github\.ref == 'refs\/heads\/master'/,
    );
  });

  it("needs lint/typecheck/test (ci) and test:db before production", () => {
    expect(jobs.production).toMatch(/needs: \[ci, test-db\]/);
    expect(jobs.ci).toMatch(/uses: \.\/\.github\/workflows\/ci\.yml/);
    expect(ci).toMatch(/workflow_call:/);
    for (const step of ["pnpm lint", "pnpm typecheck", "pnpm test"])
      expect(ci).toContain(`run: ${step}`);
    expect(jobs["test-db"]).toContain("run: pnpm test:db");
    // #55: schema check after the stack and pgTAP, with an install before it
    const j = jobs["test-db"]!;
    expect(j).toContain("run: pnpm install --frozen-lockfile");
    expect(j.indexOf("run: supabase start")).toBeLessThan(
      j.indexOf("run: pnpm test:db"),
    );
    expect(j.indexOf("run: pnpm test:db")).toBeLessThan(
      j.indexOf("run: pnpm test:schema"),
    );
    expect(j.indexOf("run: pnpm install --frozen-lockfile")).toBeLessThan(
      j.indexOf("run: pnpm test:schema"),
    );
  });

  it("uses the production environment in the production job and nowhere else", () => {
    expect(jobs.production).toMatch(/^ {4}environment: production$/m);
    expect(code(deploy).match(/environment:/g)).toHaveLength(1);
  });

  it("references secrets and vars only in the production job", () => {
    expect(code(deploy).match(/\b(secrets|vars)\./g)?.length).toBe(
      code(jobs.production!).match(/\b(secrets|vars)\./g)?.length,
    );
    for (const name of ["ci", "test-db", "dry-run"])
      expect(code(jobs[name]!)).not.toMatch(
        /\b(secrets|vars)\.|secrets: inherit/,
      );
    expect(code(jobs.production!)).toMatch(/secrets\.SUPABASE_ACCESS_TOKEN/);
    expect(code(jobs.production!)).toMatch(/secrets\.SUPABASE_DB_PASSWORD/);
    expect(code(jobs.production!)).toMatch(/vars\.SUPABASE_PROJECT_REF/);
  });

  it("serialises production deploys without cancelling one in progress", () => {
    expect(jobs.production).toMatch(
      /concurrency:\n {6}group: production-deploy\n {6}cancel-in-progress: false/,
    );
  });

  it("pushes migrations to the linked project with --remote, never with seed or reset", () => {
    const text = code(deploy);
    expect(jobs.production).toMatch(/supabase db push --remote\b/);
    expect(text).not.toMatch(/--include-seed|db reset|--linked/);
    expect(jobs.production).toMatch(/supabase functions deploy admin-users\b/);
    expect(text).not.toMatch(/functions deploy photo-integrity/);
  });

  it("dry run is a local stack that never touches production", () => {
    const dry = jobs["dry-run"]!;
    expect(dry).toMatch(/if: github\.event_name == 'workflow_dispatch'/);
    expect(dry).toMatch(/ls -1 supabase\/migrations/);
    expect(dry).toMatch(/supabase start/);
    expect(code(dry)).not.toMatch(
      /environment:|supabase link|--remote|db push --remote/,
    );
  });

  it("installs the CLI from a pinned, checksummed release and adds no other action", () => {
    expect(deploy).toMatch(/SUPABASE_CLI_VERSION: "\d+\.\d+\.\d+"/);
    expect(deploy).toMatch(/SUPABASE_CLI_SHA256: "[0-9a-f]{64}"/);
    expect(deploy).toContain("sha256sum --check");
    const used = (t: string) =>
      new Set([...t.matchAll(/uses:\s*(\S+)/g)].map((m) => m[1]!));
    const allowed = new Set([...used(ci), "./.github/workflows/ci.yml"]);
    for (const u of used(deploy)) expect(allowed).toContain(u);
  });
});
