import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { metadata } from "./layout";
import Home from "./page";

describe("Home", () => {
  it("shows the title as a heading", () => {
    render(<Home />);
    expect(
      screen.getByRole("heading", { name: "FIFO Stock & POS Admin" }),
    ).toBeInTheDocument();
  });

  it("lists the roles from the shared package", () => {
    render(<Home />);
    expect(
      screen.getByText("Roles: admin, buyer, cashier"),
    ).toBeInTheDocument();
  });
});

describe("layout metadata", () => {
  it("sets the page title", () => {
    expect(metadata.title).toBe("FIFO Stock & POS Admin");
  });
});
