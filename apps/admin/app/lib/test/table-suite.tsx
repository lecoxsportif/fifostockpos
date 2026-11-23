import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installBackend, type Backend } from "./backend";
import { resetStore } from "./next-mocks";
import { FAKE, settle } from "./ui";

// The 60-row test of #53, shared by the five list tables (Items, Batches, Shifts, Users, Audit):
// pages of 25, 25 and 10, every row once, every column sorts all 60 rows in both directions,
// Next keeps the sort and the filter, a changed sort or filter goes back to page 1, bad
// addresses behave as the default, and a page past the end shows the last one.

export interface SuiteColumn {
  header: string;
  /** The value a cell is sorted by (its text by default) */
  key?: (text: string) => string | number;
  /** The text of an empty value, which comes last in both directions */
  empty?: string;
}

export interface SuiteConfig {
  name: string;
  /** The address of the page, without a query */
  path: string;
  /** The accessible name of the table */
  region: string;
  view: () => ReactElement;
  /** Puts 60 rows into the backend */
  seed: (backend: Backend) => void;
  /** Every sortable column, as shown */
  columns: SuiteColumn[];
  /** The header of a column whose text is different in every row */
  idColumn: string;
  /** A filter that leaves more than one page (and its effect on the request) */
  filter: {
    apply: () => Promise<void>;
    total: number;
    /** A part of the last Supabase read that proves the filter was sent */
    sent: string;
    /** A part of the address that proves the filter is kept */
    address: string;
  };
  /** The default sort, as the sorted column's header and its direction */
  defaultSort: { header: string; dir: "ascending" | "descending" };
  /** How to read the Supabase reads: the part of the address that holds the table's request */
  restTable: string;
  /** The rows are sorted, filtered and paged in the browser: the endpoint is asked once */
  clientSide?: boolean;
}

const MARKER = / \((ascending|descending)\)$/;

export function runTableSuite(cfg: SuiteConfig): void {
  describe(`${cfg.name}: the 60-row table (sort, filter, page)`, () => {
    let backend: Backend;

    beforeEach(() => {
      resetStore();
      backend = installBackend();
      vi.useFakeTimers({ toFake: [...FAKE] });
      vi.setSystemTime(new Date("2026-11-22T10:00:00Z"));
      cfg.seed(backend);
      window.history.replaceState(null, "", cfg.path);
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      window.history.replaceState(null, "", "/");
    });

    const region = () => screen.getByRole("region", { name: cfg.region });
    const headerOf = (th: Element) =>
      (th.textContent ?? "").replace(MARKER, "");
    const headers = () =>
      within(region())
        .getAllByRole("columnheader")
        .map((th) => ({ th, name: headerOf(th) }));
    const th = (header: string) => {
      const found = headers().find((h) => h.name === header);
      if (!found) throw new Error(`No column ${header}`);
      return found.th;
    };
    const index = (header: string) =>
      headers().findIndex((h) => h.name === header);
    const rows = () =>
      [...region().querySelectorAll("tbody tr:not(.row-after)")].map((tr) =>
        [...tr.querySelectorAll("td")].map((td) => td.textContent ?? ""),
      );
    const press = async (name: string) => {
      fireEvent.click(screen.getByRole("button", { name }));
      await settle();
    };
    const sortBy = async (header: string) => {
      fireEvent.click(within(th(header)).getByRole("button"));
      await settle();
    };
    const open = async () => {
      render(cfg.view());
      await settle();
    };
    const next = () => press("Next");

    /** The rows of every page, from page 1 on. */
    async function all(): Promise<string[][]> {
      const out: string[][] = [];
      while (
        !screen
          .getByRole("button", { name: "Previous" })
          .hasAttribute("disabled")
      )
        await press("Previous");
      for (;;) {
        out.push(...rows());
        if (
          screen.getByRole("button", { name: "Next" }).hasAttribute("disabled")
        )
          return out;
        await next();
      }
    }

    it("shows 25, 25 and 10 rows, each row once across the pages", async () => {
      await open();
      expect(screen.getByText("Showing 1-25 of 60")).toBeInTheDocument();
      expect(screen.getByText("Page 1 of 3")).toBeInTheDocument();
      expect(rows()).toHaveLength(25);
      expect(screen.getByRole("button", { name: "Previous" })).toBeDisabled();
      const id = index(cfg.idColumn);
      const seen: string[] = [];
      seen.push(...rows().map((r) => r[id]!));
      await next();
      expect(screen.getByText("Showing 26-50 of 60")).toBeInTheDocument();
      expect(screen.getByText("Page 2 of 3")).toBeInTheDocument();
      expect(rows()).toHaveLength(25);
      seen.push(...rows().map((r) => r[id]!));
      await next();
      expect(screen.getByText("Page 3 of 3")).toBeInTheDocument();
      expect(rows()).toHaveLength(10);
      expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
      seen.push(...rows().map((r) => r[id]!));
      expect(seen).toHaveLength(60);
      expect(new Set(seen).size).toBe(60);
    });

    it("marks the default sort with aria-sort and a word", async () => {
      await open();
      const d = th(cfg.defaultSort.header);
      expect(d).toHaveAttribute("aria-sort", cfg.defaultSort.dir);
      expect(d.textContent).toContain(cfg.defaultSort.dir);
      const others = headers().filter((h) => h.th !== d);
      for (const o of others) expect(o.th).not.toHaveAttribute("aria-sort");
    });

    it.each(cfg.columns.map((c) => [c.header, c] as const))(
      "sorts all 60 rows by %s, ascending then descending",
      async (header, column) => {
        await open();
        const key = column.key ?? ((t: string) => t);
        const col = index(header);
        const check = async (dir: "ascending" | "descending") => {
          expect(th(header)).toHaveAttribute("aria-sort", dir);
          expect(th(header).textContent).toContain(dir);
          const everything = await all();
          expect(everything).toHaveLength(60);
          const idCol = index(cfg.idColumn);
          expect(new Set(everything.map((r) => r[idCol])).size).toBe(60);
          const texts = everything.map((r) => r[col]!);
          const empty = column.empty;
          const firstEmpty =
            empty === undefined ? -1 : texts.findIndex((t) => t === empty);
          if (firstEmpty >= 0)
            // Empty values come last in both directions
            expect(texts.slice(firstEmpty).every((t) => t === empty)).toBe(
              true,
            );
          const values = (
            firstEmpty >= 0 ? texts.slice(0, firstEmpty) : texts
          ).map(key);
          for (let i = 1; i < values.length; i++) {
            const cmp =
              values[i - 1]! < values[i]!
                ? -1
                : values[i - 1]! > values[i]!
                  ? 1
                  : 0;
            expect(dir === "ascending" ? cmp <= 0 : cmp >= 0).toBe(true);
          }
        };
        await sortBy(header);
        const first = th(header).getAttribute("aria-sort") as
          "ascending" | "descending";
        await check(first);
        await sortBy(header);
        await check(first === "ascending" ? "descending" : "ascending");
      },
    );

    it("keeps the sort and the filter on Next, in the request and in the address", async () => {
      await open();
      await sortBy(cfg.columns[0]!.header);
      await cfg.filter.apply();
      expect(
        screen.getByText(new RegExp(`of ${cfg.filter.total}$`)),
      ).toBeInTheDocument();
      const sorted = th(cfg.columns[0]!.header).getAttribute("aria-sort");
      await next();
      expect(screen.getByText("Page 2 of 2")).toBeInTheDocument();
      expect(th(cfg.columns[0]!.header)).toHaveAttribute("aria-sort", sorted!);
      if (!cfg.clientSide) {
        const read = backend
          .restPaths()
          .filter((p) => p.startsWith(cfg.restTable))
          .at(-1)!;
        expect(read).toContain(cfg.filter.sent);
        expect(read).toContain("limit=25&offset=25");
        expect(read).toMatch(/order=[^&]*\.(asc|desc)\./);
        const api = backend.apiCalls.at(-1)!;
        expect(api).toContain("page=2");
        expect(api).toContain(`sort=`);
      }
      expect(window.location.search).toContain(cfg.filter.address);
      expect(window.location.search).toContain("page=2");
      expect(window.location.search).toContain("sort=");
    });

    it("goes back to page 1 when the sort or the filter changes", async () => {
      await open();
      await next();
      expect(screen.getByText("Page 2 of 3")).toBeInTheDocument();
      await sortBy(cfg.columns[0]!.header);
      expect(screen.getByText("Page 1 of 3")).toBeInTheDocument();
      expect(window.location.search).not.toContain("page=");
      await next();
      await cfg.filter.apply();
      expect(screen.getByText("Page 1 of 2")).toBeInTheDocument();
      expect(window.location.search).not.toContain("page=");
    });

    it.each([
      ["page=0"],
      ["page=-1"],
      ["page=abc"],
      ["sort=nope"],
      ["dir=sideways"],
      ["sort=constructor&dir=desc"],
    ])("treats ?%s as the default, with no error", async (query) => {
      window.history.replaceState(null, "", `${cfg.path}?${query}`);
      await open();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(screen.getByText("Showing 1-25 of 60")).toBeInTheDocument();
      expect(th(cfg.defaultSort.header)).toHaveAttribute(
        "aria-sort",
        cfg.defaultSort.dir,
      );
    });

    it("shows the last page for a page past the end, and fixes the address", async () => {
      window.history.replaceState(null, "", `${cfg.path}?page=9`);
      await open();
      expect(screen.getByText("Page 3 of 3")).toBeInTheDocument();
      expect(rows()).toHaveLength(10);
      expect(window.location.search).toContain("page=3");
    });

    it("follows the Back button: sort, filter and page come from the address", async () => {
      await open();
      await next();
      expect(screen.getByText("Page 2 of 3")).toBeInTheDocument();
      window.history.back();
      await vi.advanceTimersByTimeAsync(50);
      await settle();
      expect(screen.getByText("Page 1 of 3")).toBeInTheDocument();
    });
  });
}
