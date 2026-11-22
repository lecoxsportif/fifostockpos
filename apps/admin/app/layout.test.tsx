import { describe, expect, it } from "vitest";
import { metadata } from "./layout";

describe("layout metadata", () => {
  it("sets the page title", () => {
    expect(metadata.title).toBe("FIFO Stock & POS Admin");
  });
});
