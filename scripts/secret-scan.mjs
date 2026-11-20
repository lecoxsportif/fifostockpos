// Secret scan over the files git tracks (issue #47, decision D5). No dependencies: Node
// built-ins and `git ls-files`. Run with `node scripts/secret-scan.mjs [--root <dir>]`.
// Exit code 0 = no finding, 1 = at least one finding, 2 = the scan itself could not run.
//
// What it fails on:
//   1. a private key block (PEM header)
//   2. a postgres:// or postgresql:// URL that carries a password other than an allowed one
//   3. a Supabase secret API key (sb_secret_...)
//   4. a JWT whose payload role is service_role
//
// A finding never prints the secret itself, only the file, the line and the rule.
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Published values of the local stack. Each entry says why it is safe. An entry matches a
// finding when `matches(rule, text, details)` is true.
export const ALLOW = [
  {
    why: "Password of the local Supabase database; published in the Supabase docs and in `supabase status`",
    matches: (rule, _text, d) =>
      rule === "postgres-url" && d.password === "postgres",
  },
  {
    why: "Fake replication-role password of the local PowerSync setup (powersync/setup.sql, docker-compose.yml)",
    matches: (rule, _text, d) =>
      rule === "postgres-url" && d.password === "powersync-local-fake-password",
  },
  {
    why: "Fake password of the local PowerSync bucket-storage database (powersync/docker-compose.yml)",
    matches: (rule, _text, d) =>
      rule === "postgres-url" && d.password === "powersync-storage-fake",
  },
  {
    why: "Placeholder, not a value: <angle>, [bracket], ${var}, $VAR or {brace} reference in a document or template",
    matches: (rule, _text, d) =>
      rule === "postgres-url" && /^[<[${]/.test(d.password),
  },
  {
    why: "Published secret key of the local stack, printed by `supabase status`; it only works against 127.0.0.1",
    matches: (rule, text) =>
      rule === "sb-secret" &&
      text === "sb_secret_N7UND0UgjKTVK-Uodkm0Hg_xSvEMPvz",
  },
  {
    why: "Well-known demo service_role JWT of the local stack (issuer supabase-demo, signed with the published local JWT secret); a hosted project never accepts it",
    matches: (rule, _text, d) =>
      rule === "service-role-jwt" && d.iss === "supabase-demo",
  },
  {
    why: "The published local JWT secret super-secret-jwt-token-with-at-least-32-characters-long is used by the seed and setup.sql guards; no rule fires on it, listed so a future rule does not break the local setup",
    matches: (_rule, text) =>
      text.includes("super-secret-jwt-token-with-at-least-32-characters-long"),
  },
];

const RULES = [
  {
    id: "private-key",
    // `[A-Z ]*` keeps this source line from matching itself.
    re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
  },
  {
    id: "postgres-url",
    re: /postgres(?:ql)?:\/\/([^:/\s@]+):([^@\s/]+)@/g,
    details: (m) => ({ user: m[1], password: m[2] }),
  },
  { id: "sb-secret", re: /sb_secret_[A-Za-z0-9_-]{8,}/g },
  {
    id: "service-role-jwt",
    re: /eyJ[A-Za-z0-9_-]{5,}\.([A-Za-z0-9_-]{5,})\.[A-Za-z0-9_-]*/g,
    // Only a token whose payload role is service_role is a finding.
    details: (m) => {
      try {
        const payload = JSON.parse(
          Buffer.from(m[1], "base64url").toString("utf8"),
        );
        if (payload && payload.role === "service_role")
          return { iss: payload.iss };
      } catch {
        // not a JWT
      }
      return null;
    },
  },
];

const MAX_BYTES = 5 * 1024 * 1024;

export function scanText(text) {
  const findings = [];
  for (const rule of RULES) {
    for (const m of text.matchAll(rule.re)) {
      const details = rule.details ? rule.details(m) : {};
      if (details === null) continue;
      if (ALLOW.some((a) => a.matches(rule.id, m[0], details))) continue;
      const line = text.slice(0, m.index).split("\n").length;
      findings.push({ rule: rule.id, line });
    }
  }
  return findings;
}

export function scanRepo(root) {
  const out = execFileSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "buffer",
    maxBuffer: 64 * 1024 * 1024,
  });
  const files = out.toString("utf8").split("\0").filter(Boolean);
  const findings = [];
  for (const file of files) {
    const path = join(root, file);
    let stat;
    try {
      stat = statSync(path);
    } catch {
      continue; // listed but deleted in the working tree
    }
    if (!stat.isFile() || stat.size > MAX_BYTES) continue;
    const buf = readFileSync(path);
    if (buf.includes(0)) continue; // binary
    for (const f of scanText(buf.toString("utf8")))
      findings.push({ file, ...f });
  }
  return { scanned: files.length, findings };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const i = process.argv.indexOf("--root");
  const root = i > -1 ? resolve(process.argv[i + 1]) : process.cwd();
  try {
    const { scanned, findings } = scanRepo(root);
    for (const f of findings) console.error(`${f.file}:${f.line}: ${f.rule}`);
    if (findings.length > 0) {
      console.error(
        `secret-scan: ${findings.length} finding(s) in ${scanned} tracked files`,
      );
      process.exit(1);
    }
    console.log(`secret-scan: no findings in ${scanned} tracked files`);
  } catch (err) {
    console.error(`secret-scan: could not run: ${err.message}`);
    process.exit(2);
  }
}
