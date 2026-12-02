import { AdminApiError, type AdminResponse } from "../api";
import { makeFakeAdminApi } from "../testing/fake-api";
import { flagsPath, loadQueue, parseQueue, QUEUE_PATH } from "./queue";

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
  items: item,
  ...o,
});
const res = (
  body: unknown,
  range: string | null = "0-0/1",
  status = 200,
): AdminResponse => ({
  status,
  headers: { get: (n) => (n === "Content-Range" ? range : null) },
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});

describe("A. the queue requests and their parsing", () => {
  it("A1: the path is exactly decision 4", () => {
    expect(QUEUE_PATH).toBe(
      "purchase_submissions?select=id,mode,quantity,unit_cost,total_paid,photo_path,buyer_id,captured_at,created_at,profiles!buyer_id(display_name),items(id,name,unit,barcode,created_by,creator:profiles!created_by(role),inventory_batches(count))&status=eq.pending&order=created_at.asc,id.asc&limit=20",
    );
  });

  it("A8: the flags path is exactly decision 5", () => {
    expect(flagsPath(["a", "b"])).toBe(
      "flags?select=reference_id,details&type=eq.photo_suspect&status=eq.open&reference_type=eq.submission&reference_id=in.(a,b)",
    );
  });

  it("parses rows and the total of Content-Range (Melchior has no total_paid)", async () => {
    const out = await parseQueue(res([sub()], "0-0/57", 206));
    expect(out.total).toBe(57);
    expect(out.rows[0]).toMatchObject({
      id: "s1",
      unitCost: 1250,
      totalPaid: null,
      item: { name: "Tomato Paste", batchCount: 0, creatorRole: null },
    });
  });

  it("reads the creator role and a Makola total", async () => {
    const out = await parseQueue(
      res([
        sub({
          mode: "makola",
          total_paid: 15000,
          photo_path: "b/s1.jpg",
          items: { ...item, created_by: "u", creator: { role: "buyer" } },
        }),
      ]),
    );
    expect(out.rows[0]).toMatchObject({
      totalPaid: 15000,
      photoPath: "b/s1.jpg",
      item: { createdBy: "u", creatorRole: "buyer" },
    });
  });

  it("reads the buyer name from the profiles embed (object, null, missing, blank or odd)", async () => {
    const out = await parseQueue(
      res([
        sub({ id: "a", profiles: { display_name: "  Kofi Mensah " } }),
        sub({ id: "b", profiles: { display_name: null } }),
        sub({ id: "c", profiles: null }),
        sub({ id: "d" }),
        sub({ id: "e", profiles: { display_name: "   " } }),
        sub({ id: "f", profiles: [] }),
        sub({ id: "g", profiles: { display_name: 5 } }),
      ]),
    );
    expect(out.rows.map((r) => r.buyerName)).toEqual([
      "Kofi Mensah",
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  it("an empty list: */0", async () => {
    expect(await parseQueue(res([], "*/0"))).toEqual({ rows: [], total: 0 });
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
  ])("A11: %s is bad_response", async (_n, r) => {
    await expect(parseQueue(r)).rejects.toMatchObject({ kind: "bad_response" });
  });

  it("A8: no flags request for an empty list", async () => {
    const api = makeFakeAdminApi();
    api.onRequest(
      { path: "purchase_submissions" },
      { headers: { "Content-Range": "*/0" }, body: [] },
    );
    expect(await loadQueue(api)).toEqual({ rows: [], total: 0 });
    expect(api.requests.map((r) => r.path)).toEqual([QUEUE_PATH]);
    expect(api.requests[0]!.headers).toEqual({ Prefer: "count=exact" });
  });

  it("G6: a failed flags request fails the whole load", async () => {
    const api = makeFakeAdminApi();
    api.onRequest(
      { path: "purchase_submissions" },
      { headers: { "Content-Range": "0-0/1" }, body: [sub()] },
    );
    api.onRequest({ path: "flags" }, new AdminApiError("server"));
    await expect(loadQueue(api)).rejects.toMatchObject({ kind: "server" });
  });

  it("attaches the open flag of a row", async () => {
    const api = makeFakeAdminApi();
    api.onRequest(
      { path: "purchase_submissions" },
      {
        headers: { "Content-Range": "0-1/2" },
        body: [sub(), sub({ id: "s2" })],
      },
    );
    api.onRequest(
      { path: "flags" },
      { body: [{ reference_id: "s2", details: { reasons: ["x"] } }] },
    );
    const out = await loadQueue(api);
    expect(out.rows.map((r) => r.flag)).toEqual([
      null,
      { details: { reasons: ["x"] } },
    ]);
    expect(api.requests[1]!.path).toBe(flagsPath(["s1", "s2"]));
  });
});
