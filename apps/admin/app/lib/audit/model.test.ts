import { describe, expect, it } from "vitest";
import { ApiFail } from "../data/types";
import {
  AUDIT_ACTIONS,
  actionLabel,
  actorLabel,
  auditEntryPath,
  auditBase,
  dedupe,
  fieldLines,
  parseAudit,
  targetLabel,
  type AuditRow,
} from "./model";

const ID = "11111111-2222-4333-8444-555555555555";

const row = (o: Partial<AuditRow> = {}): AuditRow => ({
  id: ID,
  actorId: "aaaaaaaa-1111-4222-8333-444455556666",
  actorEmail: "admin@example.com",
  action: "flag_resolved",
  targetType: "flag",
  targetId: "bbbbbbbb-1111-4222-8333-444455556666",
  targetEmail: null,
  before: null,
  after: {},
  createdAt: "2026-11-16T14:05:09.123456+00:00",
  ...o,
});

describe("auditBase", () => {
  it("reads the view, with every action", () => {
    const p = auditBase(null);
    expect(p).toContain("admin_audit_log?select=");
    expect(p).not.toContain("action=");
    expect(p).not.toContain("order=");
  });
  it("adds the action filter", () => {
    expect(auditBase("stock_adjusted")).toMatch(/&action=eq\.stock_adjusted$/);
  });
  it("reads one entry by id", () => {
    expect(auditEntryPath(ID)).toContain(`&id=eq.${ID}`);
  });
});

describe("labels", () => {
  it("has words for all fourteen actions", () => {
    expect(AUDIT_ACTIONS.map(actionLabel)).toEqual([
      "Approved submission",
      "Rejected submission",
      "Adjusted stock",
      "Resolved flag",
      "Created user",
      "Changed role",
      "Deactivated user",
      "Reactivated user",
      "Items merged",
      "Created item",
      "Edited item",
      "Deactivated item",
      "Reactivated item",
      "Changed password",
    ]);
  });
  it("shows an unknown action as written", () => {
    expect(actionLabel("price_set")).toBe("price_set");
  });
  it("names the actor by e-mail, or as a deleted user with the first 8 characters of the id", () => {
    expect(actorLabel(row())).toBe("admin@example.com");
    expect(actorLabel(row({ actorEmail: null }))).toBe("Deleted user aaaaaaaa");
  });
  it("shows a password change as Changed password on the user, with no field lines", () => {
    const r = row({
      action: "user_password_changed",
      targetType: "user",
      targetEmail: "cashier@example.com",
      actorEmail: "cashier@example.com",
    });
    expect(actionLabel(r.action)).toBe("Changed password");
    expect(targetLabel(r)).toBe("User cashier@example.com");
    expect(fieldLines(r.after)).toEqual([]);
  });
  it("names an item target by its name, or by 8 characters of the id without one", () => {
    expect(
      targetLabel(
        row({
          targetType: "item",
          action: "item_created",
          after: { name: "Tin of milk" },
        }),
      ),
    ).toBe("Item Tin of milk");
    expect(
      targetLabel(
        row({ targetType: "item", action: "item_updated", after: {} }),
      ),
    ).toBe("Item bbbbbbbb");
  });
  it("writes item fields as name: value, thresholds as plain integers", () => {
    expect(
      fieldLines({
        name: "Tin",
        barcode: null,
        unit: "tin",
        reorder_threshold: 12,
        target_stock: 40,
        active: false,
      }),
    ).toEqual([
      "name: Tin",
      "barcode: null",
      "unit: tin",
      "reorder_threshold: 12",
      "target_stock: 40",
      "active: false",
    ]);
  });
  it("names a target by type and the first 8 characters of its id, a user by e-mail", () => {
    expect(targetLabel(row())).toBe("Flag bbbbbbbb");
    expect(targetLabel(row({ targetType: "submission" }))).toBe(
      "Submission bbbbbbbb",
    );
    expect(targetLabel(row({ targetType: "batch" }))).toBe("Batch bbbbbbbb");
    expect(
      targetLabel(row({ targetType: "user", targetEmail: "x@example.com" })),
    ).toBe("User x@example.com");
    expect(targetLabel(row({ targetType: "user", targetEmail: null }))).toBe(
      "User bbbbbbbb",
    );
  });
});

describe("fieldLines", () => {
  it("shows selling_price and cost_price in GHS and the rest as text", () => {
    expect(
      fieldLines({
        status: "approved",
        selling_price: 1500,
        cost_price: 1000,
        quantity: 10,
        active: false,
        note: null,
      }),
    ).toEqual([
      "status: approved",
      "selling_price: GHS 15.00",
      "cost_price: GHS 10.00",
      "quantity: 10",
      "active: false",
      "note: null",
    ]);
  });
  it("shows a price that is not whole pesewas as text", () => {
    expect(fieldLines({ selling_price: "abc" })).toEqual([
      "selling_price: abc",
    ]);
  });
});

describe("parseAudit", () => {
  const raw = {
    id: ID,
    actor_id: "a",
    actor_email: null,
    action: "x",
    target_type: "flag",
    target_id: "t",
    target_email: null,
    before: null,
    after: { status: "resolved" },
    created_at: "2026-11-16T14:05:09Z",
  };
  it("reads a row, a null before and a null e-mail", () => {
    const [r] = parseAudit(JSON.stringify([raw]));
    expect(r).toMatchObject({ id: ID, actorEmail: null, before: null });
    expect(r!.after).toEqual({ status: "resolved" });
  });
  it.each([
    ["not json", "nope"],
    ["not an array", "{}"],
    ["a row that is not an object", "[1]"],
    ["a row with no after", JSON.stringify([{ ...raw, after: null }])],
    ["a before that is not an object", JSON.stringify([{ ...raw, before: 5 }])],
    ["a row with no id", JSON.stringify([{ ...raw, id: undefined }])],
  ])("%s is bad_response", (_n, text) => {
    expect(() => parseAudit(text)).toThrow(ApiFail);
    try {
      parseAudit(text);
    } catch (e) {
      expect((e as ApiFail).fail.kind).toBe("bad_response");
    }
  });
});

describe("dedupe", () => {
  it("keeps the first row of an id", () => {
    const a = row({ id: "1", action: "first" });
    const b = row({ id: "2" });
    const c = row({ id: "1", action: "second" });
    expect(dedupe([a, b, c])).toEqual([a, b]);
  });
});
