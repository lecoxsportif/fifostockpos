import { render, screen, within } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { requireAdmin } from "../lib/auth/access";
import { NAV_ITEMS } from "../lib/nav-items";
import { Redirect, resetStore, store } from "../lib/test/next-mocks";

vi.mock(
  "next/headers",
  async () => (await import("../lib/test/next-mocks")).headersMock,
);
vi.mock(
  "next/navigation",
  async () => (await import("../lib/test/next-mocks")).navigationMock,
);
vi.mock("../lib/auth/access", () => ({ requireAdmin: vi.fn() }));

// Approvals and Flags (#51), Stock and Reports (#52), Items, Shifts and Users (#53) have real pages
const REAL = [
  "Approvals",
  "Flags",
  "Stock",
  "Reports",
  "Items",
  "Shifts",
  "Users",
];
const TOKEN = "SECRET-ACCESS-TOKEN-VALUE";
const requireAdminMock = vi.mocked(requireAdmin);

type AsyncComponent<P = object> = (props: P) => Promise<ReactElement>;

const pageModules = import.meta.glob<{ default: AsyncComponent }>(
  "./**/page.tsx",
  {
    eager: true,
  },
);
const pages = Object.entries(pageModules).map(([file, m]) => ({
  file,
  Page: m.default,
}));

beforeEach(() => {
  resetStore();
  requireAdminMock.mockReset();
  requireAdminMock.mockResolvedValue({
    accessToken: TOKEN,
    email: "admin@example.test",
  });
});

describe("the dashboard pages", () => {
  it("are the home page, the eight section pages, the sub-pages, the flag record page and the shopping list", () => {
    expect(pages.map((p) => p.file).sort()).toEqual(
      [
        "./page.tsx",
        "./flags/[id]/page.tsx",
        "./stock/shopping-list/page.tsx",
        "./items/new/page.tsx",
        "./items/[id]/page.tsx",
        "./items/[id]/batches/page.tsx",
        "./shifts/[id]/page.tsx",
        "./users/new/page.tsx",
        "./users/[id]/page.tsx",
        ...NAV_ITEMS.map((i) => `.${i.href}/page.tsx`),
      ].sort(),
    );
  });

  // Fails if a page.tsx under the dashboard group does not call requireAdmin()
  it.each(pages)(
    "$file calls requireAdmin() before anything else",
    async ({ Page }) => {
      requireAdminMock.mockRejectedValue(new Redirect("/admin-only"));
      await expect(Page({})).rejects.toBeInstanceOf(Redirect);
      expect(requireAdminMock).toHaveBeenCalledTimes(1);
    },
  );

  it("send the home page to /approvals for an Admin", async () => {
    const Home = pageModules["./page.tsx"].default;
    await expect(Home({})).rejects.toMatchObject({ url: "/approvals" });
  });

  // Approvals and Flags (#51), Stock and Reports (#52) have real pages: see their own tests
  it.each(NAV_ITEMS.filter((i) => !REAL.includes(i.name)))(
    "$name is a placeholder with a heading and Coming soon.",
    async ({ name, href }) => {
      const Page = pageModules[`.${href}/page.tsx`].default;
      const { container } = render(await Page({}));
      expect(
        screen.getByRole("heading", { level: 1, name }),
      ).toBeInTheDocument();
      expect(screen.getByText("Coming soon.")).toBeInTheDocument();
      expect(container.textContent).toBe(`${name}Coming soon.`);
      expect(container.innerHTML).not.toContain(TOKEN);
    },
  );
});

describe("the dashboard layout", () => {
  async function renderLayout(pathname = "/approvals") {
    const { default: Layout } = (await import("./layout")) as {
      default: AsyncComponent<{ children: ReactNode }>;
    };
    store.headers.set("x-test-pathname", pathname);
    return render(await Layout({ children: <p>page body</p> }));
  }

  it("calls requireAdmin() before rendering", async () => {
    const { default: Layout } = (await import("./layout")) as {
      default: AsyncComponent<{ children: ReactNode }>;
    };
    requireAdminMock.mockRejectedValue(new Redirect("/sign-in"));
    await expect(Layout({ children: null })).rejects.toBeInstanceOf(Redirect);
  });

  it("shows one Main navigation with the eight links in order", async () => {
    await renderLayout();
    const navs = screen.getAllByRole("navigation");
    expect(navs).toHaveLength(1);
    const nav = screen.getByRole("navigation", { name: "Main" });
    const links = within(nav).getAllByRole("link");
    expect(links.map((l) => l.textContent)).toEqual([
      "Approvals",
      "Items",
      "Stock",
      "Flags",
      "Shifts",
      "Reports",
      "Users",
      "Audit",
    ]);
    expect(links.map((l) => l.getAttribute("href"))).toEqual([
      "/approvals",
      "/items",
      "/stock",
      "/flags",
      "/shifts",
      "/reports",
      "/users",
      "/audit",
    ]);
  });

  it("marks only the current page with aria-current", async () => {
    await renderLayout("/stock");
    const current = screen
      .getAllByRole("link")
      .filter((l) => l.getAttribute("aria-current") === "page");
    expect(current.map((l) => l.textContent)).toEqual(["Stock"]);
  });

  it.each([
    ["/stock", "Stock"],
    ["/stock/shopping-list", "Stock"],
    ["/reports", "Reports"],
    ["/flags", "Flags"],
    ["/flags/00000001-0000-4000-8000-000000000000", "Flags"],
  ])("on %s only %s is current", async (path, name) => {
    await renderLayout(path);
    const current = screen
      .getAllByRole("link")
      .filter((l) => l.getAttribute("aria-current") === "page");
    expect(current.map((l) => l.textContent)).toEqual([name]);
  });

  it("does not mark a section whose name only starts the same way", async () => {
    await renderLayout("/stockpile");
    expect(
      screen
        .getAllByRole("link")
        .filter((l) => l.getAttribute("aria-current") === "page"),
    ).toEqual([]);
  });

  it("hides the header (navigation, email, Sign out) when printing", async () => {
    const { container } = await renderLayout();
    expect(container.querySelector("header")).toHaveClass("no-print");
    expect(screen.getByRole("navigation", { name: "Main" })).toHaveClass(
      "no-print",
    );
  });

  it("shows the email, the Sign out button and the page", async () => {
    await renderLayout();
    expect(screen.getByText("admin@example.test")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Sign out" }),
    ).toBeInTheDocument();
    expect(screen.getByText("page body")).toBeInTheDocument();
  });

  it("hides the email but not the page when there is none", async () => {
    requireAdminMock.mockResolvedValue({ accessToken: TOKEN });
    await renderLayout();
    expect(screen.queryByText(/@/)).not.toBeInTheDocument();
    expect(screen.getByText("page body")).toBeInTheDocument();
  });

  it("puts no token in the markup", async () => {
    const { container } = await renderLayout();
    expect(container.innerHTML).not.toContain(TOKEN);
  });

  it("has a Sign out button on every page", async () => {
    for (const { href } of NAV_ITEMS.filter((i) => !REAL.includes(i.name))) {
      const Page = pageModules[`.${href}/page.tsx`].default;
      const Layout = (
        (await import("./layout")) as {
          default: AsyncComponent<{ children: ReactNode }>;
        }
      ).default;
      render(await Layout({ children: await Page({}) }));
      expect(screen.getAllByRole("button", { name: "Sign out" })).toHaveLength(
        1,
      );
      document.body.innerHTML = "";
    }
  });
});
