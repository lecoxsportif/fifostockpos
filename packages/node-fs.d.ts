// Minimal typing for the one Node API the CI matrix check uses. The root
// tsconfig has "types": [] and @types/node is not a root dependency (see #99).
declare module "node:fs" {
  export function readFileSync(path: URL, encoding: "utf8"): string;
}

interface ImportMeta {
  url: string;
}
