import { AdminApiError } from "../api";
import { failureDetail, GENERIC, mapItemError } from "./errors";
import { buildListPath, encodeSearch, EMPTY_QUERY } from "./paths";
import { countLine, parseItemRows, parseTotal } from "./rows";
import { sumStock } from "./stock";
import {
  buildCreateBody,
  buildPatchBody,
  checkBarcode,
  parseWholeNumber,
  validateForm,
  type StoredItem,
} from "./validate";

const BS = "\\";
const sqlstate = (code: string) =>
  new AdminApiError("server", undefined, { status: 400, code });

describe("encodeSearch", () => {
  const decoded = (t: string) => decodeURIComponent(encodeSearch(t));
  it.each([
    ["rice", '(name.ilike."*rice*",barcode.ilike."*rice*")'],
    ["50%", `(name.ilike."*50${BS}${BS}%*",barcode.ilike."*50${BS}${BS}%*")`],
    ["a_b", `(name.ilike."*a${BS}${BS}_b*",barcode.ilike."*a${BS}${BS}_b*")`],
    ["a,b", '(name.ilike."*a,b*",barcode.ilike."*a,b*")'],
    ["(x)", '(name.ilike."*(x)*",barcode.ilike."*(x)*")'],
    ['"q"', `(name.ilike."*${BS}"q${BS}"*",barcode.ilike."*${BS}"q${BS}"*")`],
    [BS, `(name.ilike."*${BS.repeat(4)}*",barcode.ilike."*${BS.repeat(4)}*")`],
    [".", '(name.ilike."*.*",barcode.ilike."*.*")'],
  ])("%s is LIKE-escaped, quote-escaped, then URI-encoded", (text, want) => {
    expect(decoded(text)).toBe(want);
    expect(encodeSearch(text)).toBe(encodeURIComponent(want));
  });

  it("leaves no raw comma, quote or backslash in the value", () => {
    expect(encodeSearch('a,b"c(d)' + BS)).not.toMatch(/[,"\\]/);
  });
});

describe("buildListPath", () => {
  const SELECT =
    "id,name,barcode,unit,reorder_threshold,target_stock,active,created_by,creator:profiles!created_by(role)";
  it("page one, all, no buyer filter", () => {
    expect(buildListPath(EMPTY_QUERY, 0)).toBe(
      `items?select=${SELECT}&order=name.asc,id.asc&limit=50&offset=0`,
    );
  });
  it("offset, status and the inner-join buyer filter", () => {
    expect(
      buildListPath({ search: "", status: "active", buyer: true }, 100),
    ).toBe(
      "items?select=id,name,barcode,unit,reorder_threshold,target_stock,active,created_by,creator:profiles!created_by!inner(role)&order=name.asc,id.asc&limit=50&offset=100&active=eq.true&creator.role=eq.buyer",
    );
    expect(
      buildListPath({ search: "", status: "inactive", buyer: false }, 0),
    ).toMatch(/&active=eq\.false$/);
  });
  it("adds the encoded search last", () => {
    expect(
      buildListPath({ search: "a_b", status: "all", buyer: false }, 0),
    ).toBe(
      `items?select=${SELECT}&order=name.asc,id.asc&limit=50&offset=0&or=${encodeSearch("a_b")}`,
    );
  });
});

describe("parseWholeNumber", () => {
  const T = "reorder threshold" as const;
  it.each(["0", "7", "007", "1200", "9007199254740991", "  5  "])(
    "%s is valid",
    (t) => expect(parseWholeNumber(t, T).ok).toBe(true),
  );
  it("007 is 7 and the maximum is exact", () => {
    expect(parseWholeNumber("007", T)).toEqual({ ok: true, value: 7 });
    expect(parseWholeNumber("9007199254740991", T)).toEqual({
      ok: true,
      value: 9007199254740991,
    });
  });
  it("empty", () =>
    expect(parseWholeNumber(" ", T)).toEqual({
      ok: false,
      error: "Enter the reorder threshold",
    }));
  it.each(["-1", "1.5", "1e3", "+5", "1,000", "abc", "1 0"])(
    "%s is not only digits",
    (t) =>
      expect(parseWholeNumber(t, "target stock")).toEqual({
        ok: false,
        error: "Target stock must be a whole number of 0 or more",
      }),
  );
  it("one above the maximum is too large (BigInt, not Number)", () => {
    expect(parseWholeNumber("9007199254740992", T)).toEqual({
      ok: false,
      error: "Reorder threshold is too large",
    });
    expect(parseWholeNumber("99999999999999999999", "target stock")).toEqual({
      ok: false,
      error: "Target stock is too large",
    });
  });
});

describe("checkBarcode", () => {
  it("empty is no barcode", () =>
    expect(checkBarcode("  ")).toEqual({ ok: true, value: "" }));
  it("trims and keeps the case", () =>
    expect(checkBarcode(" ABC-1 ")).toEqual({ ok: true, value: "ABC-1" }));
  it.each(["a b", "a\tb", "a\nb"])("%j has whitespace inside", (t) =>
    expect(checkBarcode(t)).toEqual({
      ok: false,
      error: "Barcode must not contain spaces",
    }),
  );
  it("64 is fine, 65 is not", () => {
    expect(checkBarcode("1".repeat(64)).ok).toBe(true);
    expect(checkBarcode("1".repeat(65))).toEqual({
      ok: false,
      error: "Barcode must be 64 characters or fewer",
    });
  });
});

describe("validateForm", () => {
  const ok = {
    name: " Rice ",
    unit: " bag ",
    barcode: "",
    reorderThreshold: "007",
    targetStock: "10",
  };
  it("trims and parses", () => {
    expect(validateForm(ok)).toEqual({
      ok: true,
      parsed: {
        name: "Rice",
        unit: "bag",
        barcode: "",
        reorderThreshold: 7,
        targetStock: 10,
      },
    });
  });
  it("0 and 0, and target equal to threshold, are valid", () => {
    expect(
      validateForm({ ...ok, reorderThreshold: "0", targetStock: "0" }).ok,
    ).toBe(true);
    expect(
      validateForm({ ...ok, reorderThreshold: "5", targetStock: "5" }).ok,
    ).toBe(true);
  });
  it("reports every error at once, with the exact texts", () => {
    const r = validateForm({
      name: "",
      unit: "x".repeat(31),
      barcode: "a b",
      reorderThreshold: "",
      targetStock: "-1",
    });
    expect(r).toEqual({
      ok: false,
      errors: {
        name: "Enter the item name",
        unit: "Unit must be 30 characters or fewer",
        barcode: "Barcode must not contain spaces",
        reorderThreshold: "Enter the reorder threshold",
        targetStock: "Target stock must be a whole number of 0 or more",
      },
    });
  });
  it("target below threshold is shown under Target stock only when both are valid", () => {
    expect(
      validateForm({ ...ok, reorderThreshold: "5", targetStock: "4" }),
    ).toEqual({
      ok: false,
      errors: {
        targetStock: "Target stock must be at least the reorder threshold",
      },
    });
    expect(
      validateForm({ ...ok, reorderThreshold: "x", targetStock: "4" }),
    ).toEqual({
      ok: false,
      errors: {
        reorderThreshold:
          "Reorder threshold must be a whole number of 0 or more",
      },
    });
  });
  it("an unchanged legacy name or unit is not re-checked against the UI limits", () => {
    const stored: StoredItem = {
      id: "i",
      name: "N".repeat(120),
      unit: "u".repeat(40),
      barcode: "has space",
      reorder_threshold: 1,
      target_stock: 2,
      active: true,
    };
    const values = {
      name: stored.name,
      unit: stored.unit,
      barcode: "has space",
      reorderThreshold: "1",
      targetStock: "3",
    };
    expect(validateForm(values, stored).ok).toBe(true);
    // A changed one is checked.
    expect(validateForm({ ...values, name: "N".repeat(101) }, stored).ok).toBe(
      false,
    );
    // The number rules always run.
    expect(
      validateForm(
        { ...values, reorderThreshold: "9", targetStock: "3" },
        stored,
      ).ok,
    ).toBe(false);
  });
});

describe("request bodies", () => {
  const p = {
    name: "Rice",
    unit: "bag",
    barcode: "",
    reorderThreshold: 1,
    targetStock: 2,
  };
  it("create: no barcode when empty, no created_by, active true", () => {
    expect(buildCreateBody("id-1", p)).toEqual({
      id: "id-1",
      name: "Rice",
      unit: "bag",
      reorder_threshold: 1,
      target_stock: 2,
      active: true,
    });
    expect(buildCreateBody("id-1", { ...p, barcode: "ABC-1" })).toMatchObject({
      barcode: "ABC-1",
    });
  });
  const stored: StoredItem = {
    id: "id-1",
    name: "Rice",
    unit: "bag",
    barcode: "ABC",
    reorder_threshold: 1,
    target_stock: 2,
    active: true,
  };
  it("patch: only changed fields, database names", () => {
    expect(buildPatchBody(stored, { ...p, barcode: "ABC" })).toEqual({});
    expect(
      buildPatchBody(stored, {
        ...p,
        name: "Rice 2",
        barcode: "ABC",
        targetStock: 9,
      }),
    ).toEqual({ name: "Rice 2", target_stock: 9 });
  });
  it("patch: a cleared barcode is null, a set one is the string", () => {
    expect(buildPatchBody(stored, p)).toEqual({ barcode: null });
    expect(
      buildPatchBody({ ...stored, barcode: null }, { ...p, barcode: "Z" }),
    ).toEqual({ barcode: "Z" });
    expect(buildPatchBody({ ...stored, barcode: null }, p)).toEqual({});
  });
});

describe("mapItemError", () => {
  const save = (e: unknown) => mapItemError(e, true);
  it("23505 on a save asks for the lookup, elsewhere it is generic", () => {
    expect(save(sqlstate("23505")).duplicate).toBe(true);
    expect(mapItemError(sqlstate("23505"), false)).toMatchObject({
      duplicate: false,
      message: GENERIC,
    });
  });
  it("23514 on a save", () => {
    expect(save(sqlstate("23514")).message).toBe(
      "The values were rejected. Check them and try again",
    );
  });
  it("maps by code, not by status", () => {
    // HTTP 409 with another code is not a duplicate.
    const e = new AdminApiError("server", undefined, {
      status: 409,
      code: "XX000",
    });
    expect(save(e).message).toBe(GENERIC);
    const f = new AdminApiError("server", undefined, {
      status: 500,
      code: "23505",
    });
    expect(save(f).duplicate).toBe(true);
  });
  it.each([
    [sqlstate("42501"), "You are not allowed to do this", false],
    [new AdminApiError("forbidden"), "You are not allowed to do this", false],
    [sqlstate("22P02"), GENERIC, false],
    [
      new AdminApiError("offline"),
      "No answer from the server. Try again.",
      true,
    ],
    [
      new AdminApiError("timeout"),
      "No answer from the server. Try again.",
      true,
    ],
    [
      new AdminApiError("unauthorized"),
      "Your session ended. Sign out and sign in again.",
      false,
    ],
    [new AdminApiError("bad_response"), GENERIC, false],
    [new AdminApiError("server"), GENERIC, false],
    [new Error("x"), GENERIC, false],
    ["nope", GENERIC, false],
  ])("%#: message and connection flag", (e, message, connection) => {
    expect(save(e)).toMatchObject({ message, connection });
  });
  it("failureDetail is null for a plain failure", () => {
    expect(failureDetail(new Error("x"))).toBeNull();
    expect(failureDetail(new AdminApiError("forbidden"))).toBe(
      "You are not allowed to do this",
    );
  });
});

describe("sumStock", () => {
  it("sums, and no rows is 0", () => {
    expect(sumStock("[]")).toBe(0);
    expect(
      sumStock(
        JSON.stringify([{ quantity_remaining: 5 }, { quantity_remaining: 14 }]),
      ),
    ).toBe(19);
  });
  it.each([
    "not json",
    "{}",
    "[1]",
    '[{"quantity_remaining":"5"}]',
    '[{"quantity_remaining":-1}]',
    "[{}]",
  ])("%s is bad_response", (t) => {
    expect(() => sumStock(t)).toThrow(
      expect.objectContaining({ kind: "bad_response" }),
    );
  });
});

describe("rows", () => {
  it("parseTotal reads Content-Range", () => {
    expect(parseTotal("0-49/137")).toBe(137);
    expect(parseTotal("*/0")).toBe(0);
    for (const bad of [null, "", "0-49/*", "x"])
      expect(() => parseTotal(bad)).toThrow(
        expect.objectContaining({ kind: "bad_response" }),
      );
  });
  it("countLine", () => {
    expect(countLine(50, 137)).toBe("Showing 50 of 137");
    expect(countLine(137, 137)).toBe("137 items");
    expect(countLine(1, 1)).toBe("1 item");
    expect(countLine(0, 0)).toBe("0 items");
  });
  it("parseItemRows maps the buyer creator and rejects a wrong shape", () => {
    const row = {
      id: "a",
      name: "n",
      barcode: null,
      unit: "u",
      reorder_threshold: 1,
      target_stock: 2,
      active: false,
      created_by: "x",
      creator: { role: "buyer" },
    };
    expect(parseItemRows(JSON.stringify([row]))[0]).toMatchObject({
      active: false,
      createdByBuyer: true,
    });
    expect(
      parseItemRows(JSON.stringify([{ ...row, creator: null }]))[0]!
        .createdByBuyer,
    ).toBe(false);
    expect(() => parseItemRows('{"a":1}')).toThrow();
    expect(() =>
      parseItemRows(JSON.stringify([{ ...row, name: 1 }])),
    ).toThrow();
  });
});
