import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getAccess } from "../lib/auth/access";
import type { SignInState } from "../lib/auth/sign-in-state";
import { redirectOf } from "../lib/test/next-mocks";
import SignInPage from "./page";
import { SignInForm } from "./sign-in-form";

vi.mock(
  "next/headers",
  async () => (await import("../lib/test/next-mocks")).headersMock,
);
vi.mock(
  "next/navigation",
  async () => (await import("../lib/test/next-mocks")).navigationMock,
);
vi.mock("../lib/auth/access", () => ({ getAccess: vi.fn() }));

const signInMock = vi.hoisted(() => vi.fn());
vi.mock("../lib/auth/actions", () => ({ signIn: signInMock }));

beforeEach(() => {
  signInMock.mockReset();
  vi.mocked(getAccess).mockReset();
  vi.mocked(getAccess).mockResolvedValue({ kind: "signed-out" });
});

describe("the sign-in page", () => {
  it("shows the heading and the form without a session", async () => {
    render(await SignInPage({ searchParams: Promise.resolve({}) }));
    expect(
      screen.getByRole("heading", { name: "Sign in" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Email")).toHaveAttribute("type", "email");
    expect(screen.getByLabelText("Password")).toHaveAttribute(
      "type",
      "password",
    );
    expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
  });

  it("carries a safe return-to in a hidden field", async () => {
    const { container } = render(
      await SignInPage({
        searchParams: Promise.resolve({ next: "/stock?x=1" }),
      }),
    );
    expect(
      container.querySelector<HTMLInputElement>("input[name=next]")?.value,
    ).toBe("/stock?x=1");
  });

  it.each(["//evil.example", ["/a", "/b"], undefined, "/sign-in"])(
    "replaces the unsafe return-to %j with /approvals",
    async (next) => {
      const { container } = render(
        await SignInPage({
          searchParams: Promise.resolve({ next: next as string | undefined }),
        }),
      );
      expect(
        container.querySelector<HTMLInputElement>("input[name=next]")?.value,
      ).toBe("/approvals");
    },
  );

  it("sends a valid Admin session to /approvals", async () => {
    vi.mocked(getAccess).mockResolvedValue({ kind: "admin", accessToken: "t" });
    expect(
      await redirectOf(SignInPage({ searchParams: Promise.resolve({}) })),
    ).toBe("/approvals");
  });

  it.each([{ kind: "not-admin" }, { kind: "unavailable" }] as const)(
    "shows the form, with no redirect, for cookies that fail the check (%j)",
    async (access) => {
      vi.mocked(getAccess).mockResolvedValue(access);
      render(await SignInPage({ searchParams: Promise.resolve({}) }));
      expect(
        screen.getByRole("heading", { name: "Sign in" }),
      ).toBeInTheDocument();
    },
  );
});

describe("the sign-in form", () => {
  it("shows validation messages next to the form as alerts", async () => {
    const state: SignInState = {
      email: "",
      emailError: "Enter your email",
      passwordError: "Enter your password",
    };
    signInMock.mockResolvedValue(state);
    render(<SignInForm next="/approvals" />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    });
    const alerts = await screen.findAllByRole("alert");
    expect(alerts.map((a) => a.textContent)).toEqual([
      "Enter your email",
      "Enter your password",
    ]);
  });

  it("shows the wrong-credentials message, keeps the email and empties the password", async () => {
    signInMock.mockResolvedValue({
      email: "admin@example.test",
      formError: "Wrong email or password",
    } satisfies SignInState);
    render(<SignInForm next="/approvals" />);
    fireEvent.change(screen.getByLabelText("Email"), {
      target: { value: "admin@example.test" },
    });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "secret" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Wrong email or password",
    );
    expect(screen.getByLabelText("Email")).toHaveValue("admin@example.test");
    expect(screen.getByLabelText("Password")).toHaveValue("");
  });

  it("posts the fields and the hidden next to the action", async () => {
    signInMock.mockResolvedValue({ email: "a@b.test" });
    render(<SignInForm next="/stock?x=1" />);
    fireEvent.change(screen.getByLabelText("Email"), {
      target: { value: "a@b.test" },
    });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "pw" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    });
    const form = signInMock.mock.calls[0][1] as FormData;
    expect(form.get("email")).toBe("a@b.test");
    expect(form.get("password")).toBe("pw");
    expect(form.get("next")).toBe("/stock?x=1");
  });
});
