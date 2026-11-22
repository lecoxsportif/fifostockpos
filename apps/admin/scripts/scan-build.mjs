// Build-output scan (#50). Node built-ins only. Run with `pnpm --filter admin scan:build`
// after `pnpm --filter admin build`, or `node scripts/scan-build.mjs [--root <app dir>]`.
// Exit code 0 = clean, 1 = a finding, 2 = the scan could not run (no build output).
//
// It walks <root>/.next/static and <root>/.next/server (not .next/cache) and fails on:
//   1. a JWT whose payload role is service_role
//   2. the text sb_secret_
//   3. the text SERVICE_ROLE
//   4. the value of SUPABASE_SERVICE_ROLE_KEY, when that variable is set
// The anon JWT (role anon) is allowed. A finding names the file and the rule, never the secret.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCAN_DIRS = [join(".next", "static"), join(".next", "server")];
const JWT = /eyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g;

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (entry.isFile()) yield full;
  }
}

function jwtRole(token) {
  try {
    const payload = token.split(".")[1];
    return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")).role;
  } catch {
    return undefined;
  }
}

/** Findings as { file, rule } for one file's text. */
export function scanText(text, serviceKey) {
  const rules = [];
  if (text.match(JWT)?.some((t) => jwtRole(t) === "service_role"))
    rules.push("service_role JWT");
  if (text.includes("sb_secret_")) rules.push("sb_secret_ key");
  if (text.includes("SERVICE_ROLE")) rules.push("SERVICE_ROLE text");
  if (serviceKey && text.includes(serviceKey))
    rules.push("value of SUPABASE_SERVICE_ROLE_KEY");
  return rules;
}

/**
 * @param {string} root the app directory that holds .next
 * @param {string | undefined} serviceKey
 * @returns {{ findings: { file: string, rule: string }[], scanned: number }}
 */
export function scanBuild(root, serviceKey) {
  const findings = [];
  let scanned = 0;
  for (const dir of SCAN_DIRS) {
    const base = join(root, dir);
    for (const file of walk(base)) {
      scanned += 1;
      const text = readFileSync(file, "latin1");
      for (const rule of scanText(text, serviceKey))
        findings.push({ file: relative(root, file), rule });
    }
  }
  return { findings, scanned };
}

function main() {
  const i = process.argv.indexOf("--root");
  const root = resolve(
    i > -1
      ? process.argv[i + 1]
      : fileURLToPath(new URL("..", import.meta.url)),
  );
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || undefined;
  let result;
  try {
    result = scanBuild(root, serviceKey);
  } catch {
    console.error(
      "scan-build: no build output found, run `pnpm --filter admin build` first",
    );
    process.exit(2);
  }
  for (const f of result.findings)
    console.error(`scan-build: ${f.file}: ${f.rule}`);
  if (result.findings.length > 0) {
    console.error(`scan-build: ${result.findings.length} finding(s)`);
    process.exit(1);
  }
  console.log(`scan-build: ${result.scanned} files scanned, no secret found`);
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  main();
