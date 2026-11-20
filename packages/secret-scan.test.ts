import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// Tests scripts/secret-scan.mjs (issue #47). Every fake secret is built from pieces here,
// so no complete secret is stored in this file (the scan runs over it too).

const SCRIPT = resolve(__dirname, "..", "scripts", "secret-scan.mjs");
const REPO = resolve(__dirname, "..");

const b64url = (v: unknown) =>
  Buffer.from(JSON.stringify(v)).toString("base64url");
const jwt = (payload: unknown) =>
  [b64url({ alg: "HS256", typ: "JWT" }), b64url(payload), "c2lnbmF0dXJl"].join(
    ".",
  );

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

// A throwaway git repository holding one tracked file.
function scanFile(content: string) {
  const dir = mkdtempSync(join(tmpdir(), "secret-scan-"));
  dirs.push(dir);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  writeFileSync(join(dir, "file.txt"), content);
  execFileSync("git", ["-c", "core.autocrlf=false", "add", "file.txt"], {
    cwd: dir,
  });
  return run(dir);
}

function run(root: string) {
  const r = spawnSync(process.execPath, [SCRIPT, "--root", root], {
    encoding: "utf8",
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

describe("secret scan", () => {
  it("passes on the repository as it stands", () => {
    const r = run(REPO);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
  });

  it("fails on a private key block", () => {
    const header = ["-----BEGIN", "RSA", "PRIVATE KEY-----"].join(" ");
    const r = scanFile(`${header}\nZmFrZQ==\n`);
    expect(r.code).toBe(1);
    expect(r.err).toContain("file.txt:1: private-key");
  });

  it("fails on a postgres URL with a real-looking password, both schemes", () => {
    const pw = ["not", "a", "real", "pw"].join("-");
    for (const scheme of ["postgres", "postgresql"]) {
      const r = scanFile(
        `\nDB=${scheme}://app:${pw}@db.example.test:5432/postgres\n`,
      );
      expect(r.code).toBe(1);
      expect(r.err).toContain("file.txt:2: postgres-url");
      expect(r.err).not.toContain(pw); // the secret is never echoed
    }
  });

  it("accepts the local postgres URLs, a URL without password and placeholders", () => {
    const text = [
      "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
      "postgresql://powersync_role:powersync-local-fake-password@host:5432/postgres",
      "postgresql://postgres:powersync-storage-fake@host:5432/s",
      "postgres://user@host/db",
      "postgresql://postgres:<password>@host/db",
      "postgresql://postgres:${DB_PASSWORD}@host/db",
    ].join("\n");
    expect(scanFile(text).code).toBe(0);
  });

  it("fails on an sb_secret_ key and accepts the published local one", () => {
    const fake = ["sb", "secret", "FAKEFAKEFAKE0123456789"].join("_");
    const r = scanFile(`KEY=${fake}\n`);
    expect(r.code).toBe(1);
    expect(r.err).toContain("sb-secret");
    expect(scanFile("sb_secret_N7UND0UgjKTVK-Uodkm0Hg_xSvEMPvz\n").code).toBe(
      0,
    );
  });

  it("fails on a service_role JWT of a hosted project", () => {
    const token = jwt({
      iss: "supabase",
      ref: "abcdefghijklmnopqrst",
      role: "service_role",
    });
    const r = scanFile(`token: ${token}\n`);
    expect(r.code).toBe(1);
    expect(r.err).toContain("service-role-jwt");
  });

  it("accepts an anon JWT and the demo service_role JWT of the local stack", () => {
    const anon = jwt({ iss: "supabase", role: "anon" });
    const demo = jwt({ iss: "supabase-demo", role: "service_role" });
    expect(scanFile(`${anon}\n${demo}\n`).code).toBe(0);
  });

  it("ignores something that only looks like a JWT", () => {
    expect(scanFile("eyJhbGciOi.notjson-at-all.sig\n").code).toBe(0);
  });

  it("reports the line number of each finding", () => {
    const fake = ["sb", "secret", "FAKEFAKEFAKE0123456789"].join("_");
    const r = scanFile(`a\nb\nc ${fake}\n`);
    expect(r.err).toContain("file.txt:3: sb-secret");
  });
});
