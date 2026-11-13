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

// ---- README.md Node numbers ------------------------------------------------

type Line = { n: number; text: string };

// The lines of a "## heading" section (up to the next "## "), with line numbers
function section(lines: string[], heading: string): Line[] | null {
  const start = lines.findIndex((l) => l.trimEnd() === heading);
  if (start < 0) return null;
  const out: Line[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (/^## /.test(lines[i]!)) break;
    out.push({ n: i + 1, text: lines[i]! });
  }
  return out;
}

// A README value may be a leading prefix, by whole components, of the file value
function matchesPrefix(readme: string, file: string): boolean {
  const a = readme.replace(/^v/, "").split(".");
  const b = file.trim().replace(/^v/, "").split(".");
  return a.length <= b.length && a.every((part, i) => part === b[i]);
}

const backticked = (text: string): string[] =>
  [...text.matchAll(/`([^`]*)`/g)].map((m) => m[1]!);
const isVersion = (s: string): boolean => /^[\d.]+$/.test(s);

/** Returns one message per README Node number that disagrees with the files. */
export function checkReadmeNode(
  packageJson: string,
  nvmrc: string,
  ciYml: string,
  readme: string,
): string[] {
  const enginesText = (
    JSON.parse(packageJson) as { engines?: { node?: string } }
  ).engines?.node;
  const clauses = enginesText === undefined ? null : parseEngines(enginesText);
  if (!clauses || enginesText === undefined) {
    return [`engines.node (package.json) is "${enginesText}": ${UNSUPPORTED}`];
  }
  const entries = parseMatrix(ciYml);
  if (!entries) return [`the matrix include list (ci.yml): ${UNSUPPORTED}`];
  const fixed = entries.flatMap((e) =>
    e.fixed === undefined ? [] : [e.fixed],
  );
  const pin = nvmrc.trim();
  const bound = fmt(clauses.map((c) => c.lo).sort(cmp)[0]!);
  const lines = readme.split(/\r?\n/);
  const errors: string[] = [];
  const missing = (where: string, what: string): void => {
    errors.push(`README.md (${where}): anchor not found: ${what}`);
  };

  const reqName = "Requirements";
  const req = section(lines, "## Requirements");
  if (!req) missing(reqName, 'section heading "## Requirements"');
  else {
    const line = req.find((l) => l.text.startsWith("- Node.js"));
    if (!line) missing(reqName, 'a line starting "- Node.js"');
    else {
      const at = `README.md line ${line.n} (${reqName})`;
      const v = /^- Node\.js\s+v?(\d+(?:\.\d+)*)/.exec(line.text)?.[1];
      if (v === undefined) missing(reqName, 'a version after "Node.js"');
      else if (!matchesPrefix(v, pin)) {
        errors.push(`${at}: version "${v}" but .nvmrc is ${pin}`);
      }
      const min = /the minimum is\s+v?(\d+(?:\.\d+)*)/.exec(line.text)?.[1];
      if (min === undefined) missing(reqName, '"the minimum is"');
      else if (!matchesPrefix(min, bound)) {
        errors.push(
          `${at}: minimum "${min}" but engines lower bound in package.json is ${bound}`,
        );
      }
    }
  }

  const ciName = "Continuous integration";
  const ciSec = section(lines, "## Continuous integration");
  if (!ciSec) missing(ciName, 'section heading "## Continuous integration"');
  else {
    const seen = new Set<string>();
    for (const l of ciSec) {
      const at = `README.md line ${l.n} (${ciName})`;
      for (const t of backticked(l.text)) {
        if (isVersion(t)) {
          seen.add(t);
          if (!fixed.includes(t) && !matchesPrefix(t, pin)) {
            errors.push(
              `${at}: version "${t}" is not a fixed node-version in the ci.yml matrix (${fixed.join(", ")}) or .nvmrc (${pin})`,
            );
          }
        } else if (/^>=\d+$/.test(t)) {
          if (!clauses.some((c) => c.kind === "open" && c.text === t)) {
            errors.push(
              `${at}: "${t}" is not an open-ended clause of engines "${enginesText}" in package.json`,
            );
          }
        }
      }
    }
    for (const f of fixed) {
      if (!seen.has(f)) {
        const first = ciSec.find((l) => l.text.trim() !== "");
        errors.push(
          `README.md line ${first?.n ?? "?"} (${ciName}): ci.yml matrix entry "${f}" is not mentioned in backticks`,
        );
      }
    }
  }

  const revName = "Reviewing the Node version";
  const rev = section(lines, "## Reviewing the Node version");
  if (!rev) missing(revName, 'section heading "## Reviewing the Node version"');
  else {
    const eng = rev
      .map((l) => ({ l, m: /`engines`.*?currently\s+`([^`]*)`/.exec(l.text) }))
      .find((x) => x.m);
    if (!eng) missing(revName, 'the `engines` bullet with "currently `...`"');
    else if (eng.m![1] !== enginesText) {
      errors.push(
        `README.md line ${eng.l.n} (${revName}): engines "${eng.m![1]}" but engines.node in package.json is "${enginesText}"`,
      );
    }
    const pinLine = rev
      .map((l) => ({
        l,
        m: /the pin, currently\s+v?(\d+(?:\.\d+)*)/.exec(l.text),
      }))
      .find((x) => x.m);
    if (!pinLine) missing(revName, '"the pin, currently"');
    else if (!matchesPrefix(pinLine.m![1]!, pin)) {
      errors.push(
        `README.md line ${pinLine.l.n} (${revName}): pin "${pinLine.m![1]}" but .nvmrc is ${pin}`,
      );
    }
    const fx = rev.find((l) => l.text.includes("fixed entries"));
    if (!fx) missing(revName, '"fixed entries"');
    else {
      const listed = backticked(
        fx.text.slice(fx.text.indexOf("fixed entries")),
      ).filter(isVersion);
      const same =
        listed.length === fixed.length &&
        fixed.every((f) => listed.includes(f));
      if (!same) {
        errors.push(
          `README.md line ${fx.n} (${revName}): fixed entries "${listed.join(", ")}" but the ci.yml matrix has "${fixed.join(", ")}"`,
        );
      }
    }
  }
  return errors;
}

const read = (name: string): string =>
  readFileSync(new URL(`../${name}`, import.meta.url), "utf8");

const pkg = read("package.json");
const nvmrc = read(".nvmrc");
const ci = read(".github/workflows/ci.yml");
const readme = read("README.md");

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

describe("README Node numbers", () => {
  const out = (r: string, n = nvmrc, p = pkg, y = ci): string =>
    checkReadmeNode(p, n, y, r).join("\n");
  const dropLine = (start: string): string =>
    readme
      .split("\n")
      .filter((l) => !l.startsWith(start))
      .join("\n");

  it("agree in the repo as it is today", () => {
    expect(checkReadmeNode(pkg, nvmrc, ci, readme)).toEqual([]);
  });

  it("handles CRLF line endings", () => {
    const crlf = readme.replace(/\n/g, "\r\n");
    expect(checkReadmeNode(pkg, nvmrc, ci, crlf)).toEqual([]);
  });

  it("fails on the Requirements minimum and names the line", () => {
    expect(
      out(readme.replace("the minimum is 22.13", "the minimum is 22.12")),
    ).toContain(
      'README.md line 9 (Requirements): minimum "22.12" but engines lower bound in package.json is 22.13.0',
    );
  });

  it("matches whole-component prefixes only", () => {
    expect(
      out(readme.replace("the minimum is 22.13", "the minimum is 22.1")),
    ).toContain('line 9 (Requirements): minimum "22.1"');
    expect(checkReadmeNode(pkg, "24.3.0\n", ci, readme)).toEqual([]);
  });

  it("fails on the Requirements version", () => {
    expect(out(readme.replace("- Node.js 24 ", "- Node.js 22 "))).toContain(
      'line 9 (Requirements): version "22" but .nvmrc is 24',
    );
  });

  it("fails on a wrong pin in the review section", () => {
    expect(
      out(readme.replace("(the pin, currently 24)", "(the pin, currently 22)")),
    ).toContain('(Reviewing the Node version): pin "22" but .nvmrc is 24');
  });

  it("fails on a wrong version in the CI paragraph", () => {
    const o = out(readme.replace("and `26` (the", "and `28` (the"));
    expect(o).toContain('line 70 (Continuous integration): version "28"');
    expect(o).toContain('matrix entry "26" is not mentioned');
  });

  it("fails on a backticked >=N that engines does not have", () => {
    expect(out(readme.replace("`>=26`", "`>=28`"))).toContain(
      'line 70 (Continuous integration): ">=28" is not an open-ended clause',
    );
  });

  it("fails on a fixed matrix entry the README does not mention", () => {
    expect(out(readme.replace("`22.13.0` (lower", "22.13.0 (lower"))).toContain(
      'matrix entry "22.13.0" is not mentioned',
    );
  });

  it("fails when the engines string in the review section differs", () => {
    const edited = readme.replace(
      "`^22.13.0 || ^24.3.0 || >=26`",
      "`^22.13.0 || ^24.4.0 || >=26`",
    );
    expect(out(edited)).toContain(
      'line 83 (Reviewing the Node version): engines "^22.13.0 || ^24.4.0 || >=26" but engines.node in package.json is "^22.13.0 || ^24.3.0 || >=26"',
    );
  });

  it("fails when the fixed entries bullet differs from the matrix", () => {
    const edited = readme.replace(
      "the fixed entries `22.13.0` and `26`",
      "the fixed entries `22.13.0` and `28`",
    );
    expect(out(edited)).toContain(
      '(Reviewing the Node version): fixed entries "22.13.0, 28" but the ci.yml matrix has "22.13.0, 26"',
    );
  });

  it("says which anchor is missing instead of passing", () => {
    expect(out(dropLine("- Node.js"))).toContain(
      'anchor not found: a line starting "- Node.js"',
    );
    expect(out(readme.replace("the minimum is", "the lowest is"))).toContain(
      'anchor not found: "the minimum is"',
    );
    expect(out(readme.replace("## Continuous integration", "## CI"))).toContain(
      'anchor not found: section heading "## Continuous integration"',
    );
    expect(
      out(readme.replace("## Reviewing the Node version", "## Review")),
    ).toContain(
      'anchor not found: section heading "## Reviewing the Node version"',
    );
    expect(
      out(readme.replace("(the pin, currently 24)", "(the pin)")),
    ).toContain('anchor not found: "the pin, currently"');
    expect(out(readme.replace("the fixed entries", "the entries"))).toContain(
      'anchor not found: "fixed entries"',
    );
  });

  it("ignores prose it does not check", () => {
    const edited = readme
      .replace("end of life in April 2027", "end of life in May 2030")
      .replace("Expo SDK 58", "Expo SDK 99")
      .replace("Run `nvm use`", "Please run `nvm use`");
    expect(checkReadmeNode(pkg, nvmrc, ci, edited)).toEqual([]);
  });
});
