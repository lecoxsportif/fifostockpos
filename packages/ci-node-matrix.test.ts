import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Keeps "engines" (package.json), .nvmrc and the Node matrix in
// .github/workflows/ci.yml in agreement. See README.md, "Reviewing the Node
// version". Uses only node: built-ins and a hand-written range check.

type Triple = [number, number, number];
type Interval = { lo: Triple; hi: Triple }; // [lo, hi)

const UNSUPPORTED = "unsupported syntax, extend the check";

const cmp = (a: Triple, b: Triple): number =>
  a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
const fmt = (t: Triple): string => t.join(".");

// "26", "24.3" or "22.13.0" (optional leading v) -> the versions it stands for
function parseVersion(
  text: string,
): { parts: number[]; range: Interval } | null {
  const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(text.trim());
  if (!m) return null;
  const parts = m
    .slice(1)
    .filter((p) => p !== undefined)
    .map(Number);
  const lo: Triple = [parts[0]!, parts[1] ?? 0, parts[2] ?? 0];
  const hi: Triple = [...lo];
  hi[parts.length - 1]! += 1;
  for (let i = parts.length; i < 3; i++) hi[i] = 0;
  return { parts, range: { lo, hi } };
}

type Clause =
  | { kind: "caret"; text: string; lo: Triple; hi: Triple }
  | { kind: "open"; text: string; lo: Triple };

function parseEngines(range: string): Clause[] | null {
  const clauses: Clause[] = [];
  for (const raw of range.split("||")) {
    const text = raw.trim();
    const caret = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(text);
    const open = /^>=(\d+)$/.exec(text);
    if (caret) {
      const lo: Triple = [Number(caret[1]), Number(caret[2]), Number(caret[3])];
      clauses.push({ kind: "caret", text, lo, hi: [lo[0] + 1, 0, 0] });
    } else if (open) {
      clauses.push({ kind: "open", text, lo: [Number(open[1]), 0, 0] });
    } else {
      return null;
    }
  }
  return clauses;
}

// True if some version the (possibly partial) value stands for is allowed
function satisfies(v: Interval, clauses: Clause[]): boolean {
  return clauses.some((c) => {
    const clauseHi = c.kind === "caret" ? c.hi : null;
    return (
      (clauseHi === null || cmp(v.lo, clauseHi) < 0) && cmp(c.lo, v.hi) < 0
    );
  });
}

type Entry = { fixed?: string; file?: string };

function parseMatrix(yml: string): Entry[] | null {
  const lines = yml.split(/\r?\n/);
  const start = lines.findIndex((l) => /^\s*include:\s*$/.test(l));
  if (start < 0) return null;
  const baseIndent = /^\s*/.exec(lines[start]!)![0].length;
  const entries: Entry[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === "" || line.trim().startsWith("#")) continue;
    if (/^\s*/.exec(line)![0].length <= baseIndent) break;
    const m = /^\s*(?:-\s+)?([\w-]+):\s*(.*?)\s*$/.exec(line);
    if (!m) return null;
    const key = m[1]!;
    const value = m[2]!.replace(/\s+#.*$/, "").replace(/^(["'])(.*)\1$/, "$2");
    if (/^\s*-\s/.test(line)) entries.push({});
    const entry = entries[entries.length - 1];
    if (!entry) return null;
    if (key === "node-version") entry.fixed = value;
    else if (key === "node-version-file") entry.file = value;
  }
  return entries.length > 0 ? entries : null;
}

/** Returns one message per disagreement; an empty list means all agree. */
export function checkNodeMatrix(
  packageJson: string,
  nvmrc: string,
  ciYml: string,
): string[] {
  const enginesText = (
    JSON.parse(packageJson) as { engines?: { node?: string } }
  ).engines?.node;
  const clauses = enginesText === undefined ? null : parseEngines(enginesText);
  if (!clauses) {
    return [`engines.node (package.json) is "${enginesText}": ${UNSUPPORTED}`];
  }
  const entries = parseMatrix(ciYml);
  if (!entries) return [`the matrix include list (ci.yml): ${UNSUPPORTED}`];

  const errors: string[] = [];
  const fixed: { text: string; parts: number[]; range: Interval }[] = [];
  const files: string[] = [];
  for (const e of entries) {
    if (e.file !== undefined) files.push(e.file);
    if (e.fixed !== undefined) {
      const v = parseVersion(e.fixed);
      if (!v) {
        errors.push(
          `matrix node-version "${e.fixed}" (ci.yml): ${UNSUPPORTED}`,
        );
      } else {
        fixed.push({ text: e.fixed, ...v });
      }
    }
    if (e.fixed === undefined && e.file === undefined) {
      errors.push(
        `a matrix entry (ci.yml) has neither node-version nor node-version-file: ${UNSUPPORTED}`,
      );
    }
  }
  const ciHas = fixed.map((f) => f.text).join(", ");

  // Lowest lower bound of engines == lowest fixed matrix entry, exactly
  const bound = clauses.map((c) => c.lo).sort(cmp)[0]!;
  const lowest = [...fixed].sort((a, b) => cmp(a.range.lo, b.range.lo))[0];
  if (
    !lowest ||
    lowest.parts.length !== 3 ||
    cmp(lowest.range.lo, bound) !== 0
  ) {
    errors.push(
      `engines lower bound ${fmt(bound)} (package.json) has no matching fixed entry in the CI matrix (ci.yml has ${ciHas})`,
    );
  }

  // Each open-ended ">=N" has a fixed entry for N
  for (const c of clauses) {
    if (c.kind === "open" && !fixed.some((f) => f.text === String(c.lo[0]))) {
      errors.push(
        `engines "${c.text}" (package.json) has no fixed entry "${c.lo[0]}" in the CI matrix (ci.yml has ${ciHas})`,
      );
    }
  }

  // Exactly one node-version-file: .nvmrc, and .nvmrc satisfies engines
  if (files.length !== 1 || files[0] !== ".nvmrc") {
    errors.push(
      `the CI matrix (ci.yml) must have exactly one entry with node-version-file: .nvmrc, it has [${files.join(", ")}]`,
    );
  }
  const pinned = parseVersion(nvmrc);
  if (!pinned) {
    errors.push(`.nvmrc value "${nvmrc.trim()}": ${UNSUPPORTED}`);
  } else if (!satisfies(pinned.range, clauses)) {
    errors.push(
      `.nvmrc ${nvmrc.trim()} does not satisfy engines "${enginesText}" (package.json)`,
    );
  }

  // Every fixed entry satisfies engines
  for (const f of fixed) {
    if (!satisfies(f.range, clauses)) {
      errors.push(
        `CI matrix node-version "${f.text}" (ci.yml) does not satisfy engines "${enginesText}" (package.json)`,
      );
    }
  }
  return errors;
}

const read = (name: string): string =>
  readFileSync(new URL(`../${name}`, import.meta.url), "utf8");

const pkg = read("package.json");
const nvmrc = read(".nvmrc");
const ci = read(".github/workflows/ci.yml");

const failures = (p: string, n: string, y: string): string =>
  checkNodeMatrix(p, n, y).join("\n");

const withEntry = (v: string): string =>
  ci.replace(
    '          - label: "26"',
    `          - label: "x"\n            node-version: "${v}"\n          - label: "26"`,
  );

describe("CI Node matrix and engines", () => {
  it("agree in the repo as it is today", () => {
    expect(checkNodeMatrix(pkg, nvmrc, ci)).toEqual([]);
  });

  it("fails when the lowest engines bound has no equal matrix entry", () => {
    expect(
      failures(
        pkg,
        nvmrc,
        ci.replace('node-version: "22.13.0"', 'node-version: "22.12.0"'),
      ),
    ).toContain(
      "engines lower bound 22.13.0 (package.json) has no matching fixed entry in the CI matrix (ci.yml has 22.12.0, 26)",
    );
    expect(failures(pkg.replace("^22.13.0", "^22.14.0"), nvmrc, ci)).toContain(
      "engines lower bound 22.14.0 (package.json) has no matching fixed entry in the CI matrix (ci.yml has 22.13.0, 26)",
    );
  });

  it("requires a fixed entry for the >=N bound", () => {
    const out = failures(
      pkg,
      nvmrc,
      ci.replace('node-version: "26"', 'node-version: "28"'),
    );
    expect(out).toContain(
      'engines ">=26" (package.json) has no fixed entry "26"',
    );
  });

  it("requires .nvmrc to satisfy engines", () => {
    expect(failures(pkg, "23\n", ci)).toContain(
      ".nvmrc 23 does not satisfy engines",
    );
    expect(checkNodeMatrix(pkg, "24.3.0\n", ci)).toEqual([]);
  });

  it("requires exactly one node-version-file: .nvmrc entry", () => {
    const without = ci.replace(
      "node-version-file: .nvmrc\n",
      'node-version: "24"\n',
    );
    expect(failures(pkg, nvmrc, without)).toContain("exactly one entry");
    const twice = ci.replace(
      '          - label: "26"',
      '          - label: "again"\n            node-version-file: .nvmrc\n          - label: "26"',
    );
    expect(failures(pkg, nvmrc, twice)).toContain("exactly one entry");
  });

  it("rejects a fixed matrix entry outside engines", () => {
    for (const v of ["20", "23"]) {
      expect(failures(pkg, nvmrc, withEntry(v))).toContain(
        `CI matrix node-version "${v}" (ci.yml) does not satisfy engines`,
      );
    }
    expect(checkNodeMatrix(pkg, nvmrc, withEntry("24.5.0"))).toEqual([]);
  });

  it("fails loudly on syntax it does not understand", () => {
    expect(
      failures(
        pkg,
        nvmrc,
        ci.replace('node-version: "22.13.0"', 'node-version: "lts/*"'),
      ),
    ).toContain(UNSUPPORTED);
    expect(failures(pkg.replace("^22.13.0", "~22.13.0"), nvmrc, ci)).toContain(
      UNSUPPORTED,
    );
    expect(failures(pkg.replace(">=26", ">26"), nvmrc, ci)).toContain(
      UNSUPPORTED,
    );
    expect(failures(pkg, nvmrc, "jobs: {}\n")).toContain(UNSUPPORTED);
    expect(failures(pkg, "lts/*\n", ci)).toContain(UNSUPPORTED);
  });
});
