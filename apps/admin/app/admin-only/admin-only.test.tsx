import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getAccess } from "../lib/auth/access";
import { redirectOf } from "../lib/test/next-mocks";
import AdminOnlyPage from "./page";

vi.mock(
  "next/headers",
  async () => (await import("../lib/test/next-mocks")).headersMock,
);
vi.mock(
  "next/navigation",
  async () => (await import("../lib/test/next-mocks")).navigationMock,
);
vi.mock("../lib/auth/access", () => ({ getAccess: vi.fn() }));

beforeEach(() => vi.mocked(getAccess).mockReset());

describe("/admin-only", () => {
  it.each([{ kind: "not-admin" }] as const)(
    "shows the message and Sign out, and no navigation",
    async (access) => {
      vi.mocked(getAccess).mockResolvedValue(access);
      render(await AdminOnlyPage());
      expect(screen.getByText("This area is for Admins.")).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Sign out" }),
      ).toBeInTheDocument();
      expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
      expect(screen.queryByRole("link")).not.toBeInTheDocument();
    },
  );

  it("redirects a signed-out visitor to /sign-in", async () => {
    vi.mocked(getAccess).mockResolvedValue({ kind: "signed-out" });
    expect(await redirectOf(AdminOnlyPage())).toBe("/sign-in");
  });

  it("redirects an Admin to /approvals", async () => {
    vi.mocked(getAccess).mockResolvedValue({ kind: "admin", accessToken: "t" });
    expect(await redirectOf(AdminOnlyPage())).toBe("/approvals");
  });

  it("fails closed when the check cannot be answered", async () => {
    vi.mocked(getAccess).mockResolvedValue({ kind: "unavailable" });
    expect(await redirectOf(AdminOnlyPage())).toBe("/unavailable");
  });
});
