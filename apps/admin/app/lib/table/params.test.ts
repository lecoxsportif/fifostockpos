import { describe, expect, it } from "vitest";
import {
  countLine,
  nextSort,
  orderParam,
  pageCount,
  parsePage,
  parseTableState,
  totalOf,
  type TableSpec,
} from "./params";

const SPEC: TableSpec = {
  sorts: {
    name: { columns: ["name"] },
    status: { columns: ["active"], invert: true },
    target: { columns: ["target_type", "target_email", "target_id"] },
    id: { columns: ["id"] },
    creator: { columns: ["creator(role)"] },
  },
  defaultSort: "name",
  defaultDir: "asc",
};
const q = (s: string) => new URLSearchParams(s);

describe("table state from the address", () => {
  it("uses the default for nothing, and for a bad sort, dir or page", () => {
    const d = { sort: "name", dir: "asc", page: 1 };
    expect(parseTableState(q(""), SPEC)).toEqual(d);
    expect(parseTableState(q("sort=nope&dir=desc"), SPEC)).toEqual(d);
    expect(parseTableState(q("sort=constructor"), SPEC)).toEqual(d);
    expect(parseTableState(q("sort=name&dir=sideways"), SPEC)).toEqual(d);
  });

  it.each(["0", "-1", "abc", "1.5", "", "01x", "99999999"])(
    "reads the page %j as page 1",
    (page) => {
      expect(parsePage(page)).toBe(1);
      expect(parseTableState(q(`page=${page}`), SPEC).page).toBe(1);
    },
  );

  it("reads a valid sort, dir and page", () => {
    expect(parseTableState(q("sort=status&dir=desc&page=3"), SPEC)).toEqual({
      sort: "status",
      dir: "desc",
      page: 3,
    });
  });

  it("sorts a column other than the default ascending when the dir is missing", () => {
    expect(parseTableState(q("sort=status"), SPEC).dir).toBe("asc");
  });
});

describe("the order parameter", () => {
  it("puts empty values last in both directions and breaks ties by id", () => {
    expect(orderParam(SPEC, { sort: "name", dir: "asc", page: 1 })).toBe(
      "order=name.asc.nullslast,id.asc",
    );
    expect(orderParam(SPEC, { sort: "name", dir: "desc", page: 1 })).toBe(
      "order=name.desc.nullslast,id.asc",
    );
  });

  it("flips the direction of an inverted column", () => {
    expect(orderParam(SPEC, { sort: "status", dir: "asc", page: 1 })).toBe(
      "order=active.desc.nullslast,id.asc",
    );
  });

  it("orders by several columns, and by an embedded one", () => {
    expect(orderParam(SPEC, { sort: "target", dir: "asc", page: 1 })).toBe(
      "order=target_type.asc.nullslast,target_email.asc.nullslast,target_id.asc.nullslast,id.asc",
    );
    expect(orderParam(SPEC, { sort: "creator", dir: "desc", page: 1 })).toBe(
      "order=creator(role).desc.nullslast,id.asc",
    );
  });

  it("does not repeat id", () => {
    expect(orderParam(SPEC, { sort: "id", dir: "asc", page: 1 })).toBe(
      "order=id.asc.nullslast",
    );
  });
});

describe("paging text", () => {
  it("counts pages", () => {
    expect(pageCount(0)).toBe(1);
    expect(pageCount(25)).toBe(1);
    expect(pageCount(26)).toBe(2);
    expect(pageCount(60)).toBe(3);
  });

  it("reads the total of Content-Range", () => {
    expect(totalOf("0-24/60")).toBe(60);
    expect(totalOf("*/0")).toBe(0);
    expect(totalOf("0-24/*")).toBeNull();
    expect(totalOf(null)).toBeNull();
  });

  it("writes the count line", () => {
    expect(countLine(2, 60)).toBe("Showing 26-50 of 60");
    expect(countLine(3, 60)).toBe("Showing 51-60 of 60");
    expect(countLine(1, 25)).toBe("25 rows");
    expect(countLine(1, 1)).toBe("1 row");
  });

  it("goes ascending, then descending, then ascending again", () => {
    const s = { sort: "name", dir: "asc" as const, page: 4 };
    expect(nextSort(s, "unit")).toEqual({ sort: "unit", dir: "asc" });
    expect(nextSort(s, "name")).toEqual({ sort: "name", dir: "desc" });
    expect(nextSort({ ...s, dir: "desc" }, "name")).toEqual({
      sort: "name",
      dir: "asc",
    });
  });
});
