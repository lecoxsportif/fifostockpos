import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Money is integer pesewas: the files that format or export it use no float parsing or rounding.
// (`reports/model.ts` formats the server's margin percent, which is not money.)
const FILES = [
  "approvals/margin.ts",
  "csv.ts",
  "download.ts",
  "money/plain.ts",
  "shifts/model.ts",
  "shifts/api.ts",
  "audit/model.ts",
  "reports/csv.ts",
  "reports/api.ts",
  "reports/use-report.ts",
  "stock/api.ts",
  "stock/csv.ts",
  "stock/lists.ts",
  "stock/share-text.ts",
  "stock/use-stock-list.ts",
];

describe("C4: money code has no float arithmetic", () => {
  it.each(FILES)("%s has no parseFloat, Number( or toFixed", (file) => {
    const src = readFileSync(join(__dirname, "..", file), "utf8");
    expect(src).not.toMatch(/parseFloat|Number\(|toFixed/);
  });
});
