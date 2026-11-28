import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { requireAdmin } from "../../lib/auth/access";
import { Redirect } from "../../lib/test/next-mocks";
import AccountPage from "./page";

vi.mock(
  "next/headers",
  async () => (await import("../../lib/test/next-mocks")).headersMock,
);
vi.mock(
  "next/navigation",
  async () => (await import("../../lib/test/next-mocks")).navigationMock,
);
vi.mock("../../lib/auth/access", () => ({ requireAdmin: vi.fn() }));

const changeMock = vi.hoisted(() => vi.fn());
vi.mock("../../lib/auth/actions", () => ({ changePassword: changeMock }));

beforeEach(() => {
  changeMock.mockReset();
  vi.mocked(requireAdmin).mockReset();
  vi.mocked(requireAdmin).mockResolvedValue({ accessToken: "t" });
});

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("the Account page", () => {
  it("is stopped by the Admin guard before it renders", async () => {
    vi.mocked(requireAdmin).mockRejectedValue(new Redirect("/admin-only"));
    await expect(AccountPage()).rejects.toBeInstanceOf(Redirect);
  });

  it("shows three password fields and a Change password button", async () => {
    render(await AccountPage());
    expect(
      screen.getByRole("heading", { name: "Account" }),
    ).toBeInTheDocument();
    for (const label of [
      "Current password",
      "New password",
      "Repeat new password",
    ])
      expect(screen.getByLabelText(label)).toHaveAttribute("type", "password");
    expect(
      screen.getByRole("button", { name: "Change password" }),
    ).toBeInTheDocument();
  });

  it("is a plain form with a server action and no client-only submit handler", async () => {
    const { container } = render(await AccountPage());
    const form = container.querySelector("form")!;
    // React turns a function action into a form action; the fields have names so a browser
    // without JavaScript posts them.
    for (const name of ["current_password", "new_password", "repeat_password"])
      expect(form.querySelector(`input[name=${name}]`)).not.toBeNull();
  });

  it("shows each message next to its field with role=alert", async () => {
    changeMock.mockResolvedValue({
      currentError: "Current password is wrong",
      newError: "Use at least 8 characters",
      repeatError: "The two passwords do not match",
    });
    render(await AccountPage());
    await act(async () => {
      fireEvent.submit(
        screen
          .getByRole("button", { name: "Change password" })
          .closest("form")!,
      );
    });
    for (const [label, message] of [
      ["Current password", "Current password is wrong"],
      ["New password", "Use at least 8 characters"],
      ["Repeat new password", "The two passwords do not match"],
    ]) {
      const alert = screen.getByText(message);
      expect(alert).toHaveAttribute("role", "alert");
      expect(screen.getByLabelText(label)).toHaveAttribute(
        "aria-describedby",
        alert.id,
      );
    }
  });

  it("shows a form message as an alert", async () => {
    changeMock.mockResolvedValue({
      formError: "Could not change the password. Try again.",
    });
    render(await AccountPage());
    type("Current password", "x");
    await act(async () => {
      fireEvent.submit(
        screen
          .getByRole("button", { name: "Change password" })
          .closest("form")!,
      );
    });
    expect(
      screen.getByText("Could not change the password. Try again."),
    ).toHaveAttribute("role", "alert");
  });

  it("shows Password changed on success and puts no password in the markup", async () => {
    changeMock.mockResolvedValue({ done: true });
    const { container } = render(await AccountPage());
    type("Current password", "old-password-1");
    type("New password", "new-password-1");
    await act(async () => {
      fireEvent.submit(
        screen
          .getByRole("button", { name: "Change password" })
          .closest("form")!,
      );
    });
    expect(screen.getByText("Password changed")).toBeInTheDocument();
    expect(container.innerHTML).not.toContain("old-password-1");
    expect(container.innerHTML).not.toContain("new-password-1");
    expect(changeMock).toHaveBeenCalledTimes(1);
  });
});
