import { badgeText, rowLabel } from "./badge";

describe("E1: badgeText", () => {
  it.each([
    [null, null],
    [0, null],
    [-1, null],
    [1, "1"],
    [99, "99"],
    [100, "99+"],
    [12345, "99+"],
  ])("%p gives %p", (n, text) => {
    expect(badgeText(n)).toBe(text);
  });
});

describe("rowLabel", () => {
  const noun = { one: "open flag", many: "open flags" };
  it.each([
    [null, "Flags"],
    [0, "Flags"],
    [1, "Flags, 1 open flag"],
    [5, "Flags, 5 open flags"],
    [99, "Flags, 99 open flags"],
    [100, "Flags, more than 99 open flags"],
  ])("%p gives %p", (n, label) => {
    expect(rowLabel("Flags", n, noun)).toBe(label);
  });
  it("a row without a noun is just the name", () => {
    expect(rowLabel("Items", 5, null)).toBe("Items");
  });
});
