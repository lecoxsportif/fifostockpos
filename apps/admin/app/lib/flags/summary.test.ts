import { describe, expect, it } from "vitest";
import { ApiFail } from "../data/types";
import { mapResolveError } from "./errors";
import { dedupe, flagsPath, parseFlags, resolverLabel } from "./model";
import { parseRecord, recordPath } from "./record";
import { summarize, UNAVAILABLE } from "./summary";

describe("summarize", () => {
  it("price_variance: charged and each differing batch price", () => {
    expect(
      summarize("price_variance", {
        charged_unit_price: 1200,
        allocations: [
          { batch_id: "b", quantity: 1, unit_price_expected: 1000 },
        ],
      }),
    ).toBe("Charged GHS 12.00, batch price GHS 10.00");
    expect(
      summarize("price_variance", {
        charged_unit_price: 1200,
        allocations: [
          { unit_price_expected: 1000 },
          { unit_price_expected: 1100 },
        ],
      }),
    ).toBe("Charged GHS 12.00, batch price GHS 10.00, batch price GHS 11.00");
  });

  it("oversell", () => {
    expect(summarize("oversell", { missing_quantity: 3 })).toBe(
      "Sold 3 more than in stock",
    );
  });

  it("refund: quantity, method and the unreturned part only above 0", () => {
    expect(
      summarize("refund", {
        quantity: 2,
        refund_method: "mobile_money",
        unreturned_quantity: 1,
      }),
    ).toBe("Refunded 2 by mobile money, 1 not returned to stock");
    expect(
      summarize("refund", {
        quantity: 2,
        refund_method: "cash",
        unreturned_quantity: 0,
      }),
    ).toBe("Refunded 2 by cash");
  });

  it("cash_variance: short for a negative, over for a positive", () => {
    const d = (v: number) => ({
      expected_cash: 10000,
      counted_cash: 10000 + v,
      cash_variance: v,
    });
    expect(summarize("cash_variance", d(-1050))).toBe(
      "Expected GHS 100.00, counted GHS 89.50, variance GHS 10.50 short",
    );
    expect(summarize("cash_variance", d(250))).toBe(
      "Expected GHS 100.00, counted GHS 102.50, variance GHS 2.50 over",
    );
  });

  it("cash_variance: a superseding flag with supersedes_flag_id reads the same", () => {
    expect(
      summarize("cash_variance", {
        expected_cash: 10000,
        counted_cash: 9800,
        cash_variance: -200,
        supersedes_flag_id: "f0000000-0000-0000-0000-000000000001",
      }),
    ).toBe("Expected GHS 100.00, counted GHS 98.00, variance GHS 2.00 short");
  });

  it("photo_suspect: one phrase per reason, and the gap in the right unit", () => {
    const s = (gap: number) =>
      summarize("photo_suspect", { reasons: ["time_gap"], gap_seconds: gap });
    expect(
      summarize("photo_suspect", {
        reasons: ["duplicate_hash", "time_gap"],
        gap_seconds: 7200,
      }),
    ).toBe(
      "Same photo as an earlier submission; Photo taken 2 hours before upload",
    );
    expect(s(60)).toBe("Photo taken 1 minute before upload");
    expect(s(1800)).toBe("Photo taken 30 minutes before upload");
    expect(s(172800)).toBe("Photo taken 2 days before upload");
    expect(s(-5)).toBe("Photo time is in the future");
  });

  it("malformed details never throw and say Details unavailable", () => {
    for (const type of [
      "price_variance",
      "oversell",
      "refund",
      "cash_variance",
      "photo_suspect",
      "something_new",
    ])
      for (const details of [null, "x", [], {}, { reasons: 5 }])
        expect(summarize(type, details)).toContain(UNAVAILABLE);
    expect(summarize("price_variance", { charged_unit_price: 1200 })).toBe(
      `Charged GHS 12.00, ${UNAVAILABLE}`,
    );
    expect(summarize("cash_variance", { expected_cash: 1.5 })).toBe(
      `${UNAVAILABLE}, ${UNAVAILABLE}, ${UNAVAILABLE}`,
    );
    expect(
      summarize("photo_suspect", { reasons: ["duplicate_hash", "brand_new"] }),
    ).toBe(`Same photo as an earlier submission; ${UNAVAILABLE}`);
    expect(summarize("photo_suspect", { reasons: ["time_gap"] })).toBe(
      UNAVAILABLE,
    );
  });
});

describe("resolve errors", () => {
  const err = (code: string) => ({ kind: "server" as const, code });
  it.each([
    ["55000", "reload", "Another admin already resolved this flag"],
    ["P0002", "reload", "This flag no longer exists"],
    ["22023", "note", "A note is required"],
    ["42501", "denied", "You no longer have access to resolve flags"],
  ])("%s", (code, kind, message) => {
    expect(mapResolveError(err(code))).toEqual({ kind, message });
  });
  it("no answer is a connection error", () => {
    expect(mapResolveError({ kind: "no_answer" })).toEqual({
      kind: "connection",
      message: "No answer from the server. Try again.",
    });
  });
  it("a session that ended is its own outcome, and the rest is generic", () => {
    expect(mapResolveError({ kind: "unauthorized" }).kind).toBe("session");
    expect(mapResolveError({ kind: "forbidden" }).kind).toBe("denied");
    expect(mapResolveError({ kind: "server" })).toEqual({
      kind: "other",
      message: "Something went wrong. Try again.",
    });
  });
});

describe("model", () => {
  it("builds the paged paths", () => {
    expect(flagsPath("open", null)).toContain(
      "&status=eq.open&order=created_at.desc,id.desc&limit=20&offset=0",
    );
    expect(flagsPath("resolved", "refund", 40, 20)).toContain(
      "&status=eq.resolved&type=eq.refund&order=resolved_at.desc,id.desc&limit=40&offset=20",
    );
  });
  it("rejects a malformed answer and dedupes by id", () => {
    expect(() => parseFlags("nope")).toThrow(ApiFail);
    expect(() => parseFlags("{}")).toThrow(ApiFail);
    expect(() => parseFlags('[{"id":"a"}]')).toThrow(ApiFail);
    const row = {
      id: "a",
      type: "refund",
      reference_id: "r",
      details: {},
      status: "open",
      created_at: "2026-11-16T14:05:00Z",
    };
    const rows = parseFlags(JSON.stringify([row, row]));
    expect(dedupe(rows)).toHaveLength(1);
  });
  it("names the resolver by the first 8 characters", () => {
    expect(resolverLabel("3f9a1c2e-1111-4222-8333-444455556666")).toBe(
      "Admin 3f9a1c2e",
    );
  });
});

describe("record", () => {
  const flag = (type: string) =>
    parseFlags(
      JSON.stringify([
        {
          id: "f",
          type,
          reference_id: "ref-1",
          details: {},
          status: "open",
          created_at: "2026-11-16T14:05:00Z",
        },
      ]),
    )[0]!;
  it("reads the table of each type", () => {
    expect(recordPath(flag("oversell"))).toMatch(
      /^sale_lines\?.*id=eq\.ref-1$/,
    );
    expect(recordPath(flag("refund"))).toMatch(/^refunds\?/);
    expect(recordPath(flag("cash_variance"))).toMatch(/^shifts\?/);
    expect(recordPath(flag("photo_suspect"))).toMatch(
      /^purchase_submissions\?/,
    );
    expect(recordPath(flag("other"))).toBeNull();
  });
  it("an empty answer is no record; a wrong shape is bad_response", () => {
    expect(parseRecord(flag("oversell"), "[]")).toBeNull();
    expect(() => parseRecord(flag("oversell"), "{}")).toThrow(ApiFail);
    expect(() => parseRecord(flag("oversell"), "[1]")).toThrow(ApiFail);
  });
  it("missing fields read as Details unavailable", () => {
    const view = parseRecord(flag("cash_variance"), "[{}]")!;
    expect(view.lines).toContain(`Expected cash: ${UNAVAILABLE}`);
    expect(view.lines).toContain("Closed: not closed");
  });
});
