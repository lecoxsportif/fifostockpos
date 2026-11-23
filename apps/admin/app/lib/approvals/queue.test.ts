import { describe, expect, it } from "vitest";
import { flagsPath, parseFlags, parseQueue, QUEUE_PATH } from "./queue";

const item = {
  id: "i1",
  name: "Tomato Paste",
  unit: "400g tin",
  barcode: null,
  created_by: null,
  creator: null,
  inventory_batches: [{ count: 0 }],
};
const sub = (o: Record<string, unknown> = {}) => ({
  id: "s1",
  mode: "melchior",
  quantity: 12,
  unit_cost: 1250,
  total_paid: null,
  photo_path: null,
  buyer_id: "3f9a1c2e-0000",
  captured_at: "2026-11-16T13:58:00+00:00",
  created_at: "2026-11-16T14:05:00+00:00",
  gps_latitude: null,
  gps_longitude: null,
  items: item,
  ...o,
});
const res = (
  body: unknown,
  contentRange: string | null = "0-0/1",
  status = 200,
) => ({
  status,
  contentRange,
  text: typeof body === "string" ? body : JSON.stringify(body),
});

describe("the queue requests and their parsing", () => {
  it("the path is the phone's request plus the GPS columns", () => {
    expect(QUEUE_PATH).toBe(
      "purchase_submissions?select=id,mode,quantity,unit_cost,total_paid,photo_path,buyer_id,captured_at,created_at,gps_latitude,gps_longitude,items(id,name,unit,barcode,created_by,creator:profiles!created_by(role),inventory_batches(count))&status=eq.pending&order=created_at.asc,id.asc&limit=20",
    );
  });

  it("the flags path is the phone's", () => {
    expect(flagsPath(["a", "b"])).toBe(
      "flags?select=reference_id,details&type=eq.photo_suspect&status=eq.open&reference_type=eq.submission&reference_id=in.(a,b)",
    );
  });

  it("parses rows and the total of Content-Range (Melchior has no total_paid)", () => {
    const out = parseQueue(res([sub()], "0-0/57", 206));
    expect(out.total).toBe(57);
    expect(out.rows[0]).toMatchObject({
      id: "s1",
      unitCost: 1250,
      totalPaid: null,
      gps: null,
      item: { name: "Tomato Paste", batchCount: 0, creatorRole: null },
    });
  });

  it("reads the creator role, a Makola total and the position", () => {
    const out = parseQueue(
      res([
        sub({
          mode: "makola",
          total_paid: 15000,
          photo_path: "b/s1.jpg",
          gps_latitude: 5.6037,
          gps_longitude: -0.187,
          items: { ...item, created_by: "u", creator: { role: "buyer" } },
        }),
      ]),
    );
    expect(out.rows[0]).toMatchObject({
      totalPaid: 15000,
      photoPath: "b/s1.jpg",
      gps: { latitude: 5.6037, longitude: -0.187 },
      item: { createdBy: "u", creatorRole: "buyer" },
    });
  });

  it("a position with one column only is not recorded", () => {
    const out = parseQueue(res([sub({ gps_latitude: 5.6 })]));
    expect(out.rows[0]!.gps).toBeNull();
  });

  it("an empty list: */0", () => {
    expect(parseQueue(res([], "*/0"))).toEqual({ rows: [], total: 0 });
  });

  it.each([
    ["a body that is not an array", res({ a: 1 })],
    ["text", res("not json")],
    ["a missing Content-Range", res([sub()], null)],
    ["a malformed Content-Range", res([sub()], "0-0/x")],
    ["a non-integer quantity", res([sub({ quantity: 1.5 })])],
    ["a string quantity", res([sub({ quantity: "12" })])],
    ["a non-integer unit_cost", res([sub({ unit_cost: 12.5 })])],
    ["a non-integer total_paid", res([sub({ total_paid: 1.5 })])],
    ["a Makola row without total_paid", res([sub({ mode: "makola" })])],
    ["a missing items object", res([sub({ items: null })])],
    ["an unknown mode", res([sub({ mode: "other" })])],
    ["a position that is not a number", res([sub({ gps_latitude: "x" })])],
  ])("%s is bad_response", (_name, answer) => {
    expect(() => parseQueue(answer)).toThrowError(
      expect.objectContaining({ fail: { kind: "bad_response" } }),
    );
  });

  it("keeps the first open flag of a submission", () => {
    const flags = parseFlags(
      JSON.stringify([
        { reference_id: "s2", details: { reasons: ["x"] } },
        { reference_id: "s2", details: { reasons: ["y"] } },
      ]),
    );
    expect(flags.get("s2")).toEqual({ details: { reasons: ["x"] } });
    expect(() => parseFlags("{}")).toThrow();
  });
});
