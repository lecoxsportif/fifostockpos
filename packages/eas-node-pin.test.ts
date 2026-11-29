import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Keeps the "node" field of every build profile in apps/mobile/eas.json in
// agreement with .nvmrc (same major) and "engines" in package.json. See
// README.md, "Reviewing the Node version". Uses only node: built-ins and a
// hand-written range check.

type Triple = [number, number, number];

const cmp = (a: Triple, b: Triple): number =>
  a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

type Clause = { lo: Triple; hi: Triple | null }; // [lo, hi), hi null = open

// Supports the clause forms engines uses: "^x.y.z" and ">=N", joined by "||"
function parseEngines(range: string): Clause[] | null {
  const clauses: Clause[] = [];
  for (const raw of range.split("||")) {
    const text = raw.trim();
    const caret = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(text);
    const open = /^>=(\d+)$/.exec(text);
    if (caret) {
      const lo: Triple = [Number(caret[1]), Number(caret[2]), Number(caret[3])];
      clauses.push({ lo, hi: [lo[0] + 1, 0, 0] });
    } else if (open) {
      clauses.push({ lo: [Number(open[1]), 0, 0], hi: null });
    } else {
      return null;
    }
  }
  return clauses;
}

type Profile = { extends?: string; node?: unknown };

// The node value of a profile, following "extends"
function resolveNode(
  build: Record<string, Profile>,
  name: string,
  seen: string[] = [],
): { value: unknown } | { error: string } {
  if (seen.includes(name)) {
    return { error: `extends loop (${[...seen, name].join(" -> ")})` };
  }
  const p = build[name];
  if (!p) return { error: `extends "${name}", which is not a profile` };
  if (p.node !== undefined) return { value: p.node };
  if (p.extends === undefined) return { value: undefined };
  return resolveNode(build, p.extends, [...seen, name]);
}

/** Returns one message per problem; an empty list means eas.json agrees. */
export function checkEasNode(
  packageJson: string,
  nvmrc: string,
  easJson: string,
): string[] {
  const enginesText = (
    JSON.parse(packageJson) as { engines?: { node?: string } }
  ).engines?.node;
  const clauses = enginesText === undefined ? null : parseEngines(enginesText);
  if (!clauses) {
    return [
      `engines.node (package.json) is "${enginesText}": unsupported syntax, extend the check`,
    ];
  }
  const pin = /^v?(\d+)(?:\.\d+){0,2}$/.exec(nvmrc.trim());
  if (!pin) {
    return [
      `.nvmrc value "${nvmrc.trim()}": unsupported syntax, extend the check`,
    ];
  }
  const major = Number(pin[1]);

  const build = (JSON.parse(easJson) as { build?: Record<string, Profile> })
    .build;
  if (!build || Object.keys(build).length === 0) {
    return ["apps/mobile/eas.json has no build profiles"];
  }

  const errors: string[] = [];
  const values = new Set<string>();
  for (const name of Object.keys(build)) {
    const where = `apps/mobile/eas.json build profile "${name}"`;
    const r = resolveNode(build, name);
    if ("error" in r) {
      errors.push(`${where}: ${r.error}`);
      continue;
    }
    if (r.value === undefined) {
      errors.push(`${where} has no "node" (directly or via extends)`);
      continue;
    }
    const m =
      typeof r.value === "string"
        ? /^(\d+)\.(\d+)\.(\d+)$/.exec(r.value)
        : null;
    if (!m) {
      errors.push(
        `${where}: node ${JSON.stringify(r.value)} is not an exact x.y.z version`,
      );
      continue;
    }
    values.add(m[0]);
    const v: Triple = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (v[0] !== major) {
      errors.push(
        `${where}: node ${m[0]} has major ${v[0]} but .nvmrc is ${nvmrc.trim()} (major ${major})`,
      );
    }
    const allowed = clauses.some(
      (c) => cmp(v, c.lo) >= 0 && (!c.hi || cmp(v, c.hi) < 0),
    );
    if (!allowed) {
      errors.push(
        `${where}: node ${m[0]} does not satisfy engines "${enginesText}" (package.json)`,
      );
    }
  }
  if (values.size > 1) {
    errors.push(
      `build profiles use different node values (${[...values].join(", ")}), use one`,
    );
  }
  return errors;
}

const read = (name: string): string =>
  readFileSync(new URL(`../${name}`, import.meta.url), "utf8");

const PKG = JSON.stringify({
  engines: { node: "^22.13.0 || ^24.3.0 || >=26" },
});
const eas = (build: object): string => JSON.stringify({ build });

describe("EAS build Node version", () => {
  it("agrees with .nvmrc and engines in the repo as it is today", () => {
    expect(
      checkEasNode(
        read("package.json"),
        read(".nvmrc"),
        read("apps/mobile/eas.json"),
      ),
    ).toEqual([]);
  });

  it("accepts a profile that inherits node via extends", () => {
    const out = checkEasNode(
      PKG,
      "24",
      eas({ base: { node: "24.22.3" }, a: { extends: "base" } }),
    );
    expect(out).toEqual([]);
  });

  it("fails on a profile with no node", () => {
    const out = checkEasNode(
      PKG,
      "24",
      eas({ a: { node: "24.22.3" }, b: { distribution: "internal" } }),
    );
    expect(out).toEqual([
      'apps/mobile/eas.json build profile "b" has no "node" (directly or via extends)',
    ]);
  });

  it("fails on a non-exact value", () => {
    for (const bad of ["24", "24.22", "^24.22.3", "v24.22.3", 24]) {
      const out = checkEasNode(PKG, "24", eas({ a: { node: bad } }));
      expect(out.join("\n")).toContain("is not an exact x.y.z version");
    }
  });

  it("fails on a different major from .nvmrc", () => {
    const out = checkEasNode(PKG, "22", eas({ a: { node: "24.22.3" } }));
    expect(out.join("\n")).toContain("has major 24 but .nvmrc is 22");
  });

  it("fails on a value outside engines", () => {
    const out = checkEasNode(PKG, "24", eas({ a: { node: "24.2.0" } }));
    expect(out.join("\n")).toContain("does not satisfy engines");
  });

  it("fails when profiles disagree", () => {
    const out = checkEasNode(
      PKG,
      "24",
      eas({ a: { node: "24.22.3" }, b: { node: "24.22.2" } }),
    );
    expect(out.join("\n")).toContain("different node values");
  });

  it("fails on a broken extends", () => {
    expect(
      checkEasNode(PKG, "24", eas({ a: { extends: "zzz" } })).join("\n"),
    ).toContain('"zzz", which is not a profile');
    expect(
      checkEasNode(PKG, "24", eas({ a: { extends: "a" } })).join("\n"),
    ).toContain("extends loop");
  });

  it("fails loudly on syntax it does not understand", () => {
    const out = checkEasNode(
      JSON.stringify({ engines: { node: ">22" } }),
      "24",
      eas({ a: { node: "24.22.3" } }),
    );
    expect(out.join("\n")).toContain("unsupported syntax");
  });
});
