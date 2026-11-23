import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(__dirname, "globals.css"), "utf8");

/** The text between the braces that match the one opened at `open`. */
function block(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "{") depth++;
    if (text[i] === "}" && --depth === 0) return text.slice(open + 1, i);
  }
  throw new Error("unbalanced braces");
}

const printStart = css.indexOf("@media print");
const printBlock = block(css, css.indexOf("{", printStart));
const screenCss = css.slice(0, printStart);

/** Every rule of a block as selector list to declarations. */
function rules(text: string): Array<{ selectors: string[]; body: string }> {
  const found: Array<{ selectors: string[]; body: string }> = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  for (let m = re.exec(text); m; m = re.exec(text))
    found.push({
      selectors: (m[1] as string).split(",").map((s) => s.trim()),
      body: m[2] as string,
    });
  return found;
}

const declared = (text: string, selector: string, property: string) =>
  rules(text)
    .filter((r) => r.selectors.includes(selector))
    .map((r) =>
      new RegExp(`(?:^|[;\\s])${property}\\s*:\\s*([^;]+)`)
        .exec(r.body)?.[1]
        ?.trim(),
    )
    .filter((v) => v !== undefined)
    .at(-1);

describe("the print CSS", () => {
  it("has a @media print block", () => {
    expect(printStart).toBeGreaterThan(0);
    expect(printBlock).toContain("display");
  });

  it.each([
    ".no-print",
    "nav",
    "header",
    "button",
    "fieldset",
    "input",
    "label",
  ])("hides %s when printing", (selector) => {
    expect(declared(printBlock, selector, "display")).toBe("none");
  });

  it("shows the print header when printing and hides it on screen", () => {
    expect(declared(screenCss, ".print-only", "display")).toBe("none");
    const shown = declared(printBlock, ".print-only", "display");
    expect(shown).toBeDefined();
    expect(shown).not.toBe("none");
  });

  it("never hides a table, the totals or the oversold notice when printing", () => {
    for (const selector of [
      "table",
      "main",
      ".notice",
      ".totals",
      "section",
      "svg",
    ])
      expect(declared(printBlock, selector, "display")).not.toBe("none");
  });

  it("keeps rows together, repeats the table header and prints the bars", () => {
    expect(declared(printBlock, "tr", "break-inside")).toBe("avoid");
    expect(declared(printBlock, "thead", "display")).toBe("table-header-group");
    expect(declared(printBlock, ".bar", "print-color-adjust")).toBe("exact");
  });
});
