import { randomUUID } from "node:crypto";
import { createDataLayer } from "./data-layer";
import { DifferentUserError, ValidationError } from "./errors";
import { SCHEMA_DEF } from "./schema-def";
import { FakeDatabase } from "./testing/fake-database";
import { FakeServer } from "./testing/fake-server";
import {
  GPS,
  PHOTO_TIME,
  flush,
  idN,
  photoUri,
  recordMakola,
  until,
} from "./testing/photo-helpers";
import {
  SUPABASE_URL,
  USER_A,
  USER_B,
  FakeSession,
  UUID_V4,
  makeHarness,
  seedPhotoUpload,
} from "./testing/harness";

afterEach(() => {
  jest.useRealTimers();
});

const input = (h: ReturnType<typeof makeHarness>, over: object = {}) => ({
  itemId: randomUUID(),
  quantity: 3,
  totalPaid: 1000,
  photo: {
    path: h.files.add(photoUri(randomUUID())),
    capturedAt: PHOTO_TIME,
    gps: GPS as { latitude: number; longitude: number } | null,
  },
  ...over,
});

describe("A. local table", () => {
  it("A1: photo_uploads is local-only with exactly the columns of decision 3", () => {
    const def = SCHEMA_DEF.photo_uploads;
    expect("localOnly" in def && def.localOnly).toBe(true);
    expect(Object.keys(def.columns).sort()).toEqual(
      [
        "local_path",
        "storage_path",
        "status",
        "attempts",
        "error_code",
        "error_message",
        "created_at",
        "updated_at",
      ].sort(),
    );
    expect(def.columns.attempts).toBe("integer");
  });

  it("A2: a write to photo_uploads is never in the upload queue", async () => {
    const h = makeHarness();
    seedPhotoUpload(h.db, { id: randomUUID(), storagePath: `${USER_A}/x.jpg` });
    await h.db.execute(
      "UPDATE photo_uploads SET status = 'failed', attempts = attempts + 1",
    );
    await h.db.execute("DELETE FROM photo_uploads");
    expect(await h.layer.pendingCount()).toBe(0);
    expect(h.db.rows("ps_crud")).toHaveLength(0);
  });
});

describe("B. recordMakola", () => {
  it("B1: writes the submission and the photo row in one transaction (quantity 3, total 1000)", async () => {
    const h = makeHarness();
    const uri = h.files.add("file:///docs/purchase-photos/a.jpg");
    const itemId = randomUUID();
    const id = await h.layer.submissions.recordMakola({
      itemId,
      quantity: 3,
      totalPaid: 1000,
      photo: { path: uri, capturedAt: PHOTO_TIME, gps: GPS },
    });

    const [row] = h.db.rows("purchase_submissions");
    expect(h.db.rows("purchase_submissions")).toHaveLength(1);
    expect(row).toMatchObject({
      id,
      mode: "makola",
      item_id: itemId,
      quantity: 3,
      total_paid: 1000,
      photo_path: `${USER_A}/${id}.jpg`,
      buyer_id: USER_A,
      captured_at: "2026-11-14T09:00:00.000Z",
      gps_latitude: 5.6037,
      gps_longitude: -0.187,
      status: "pending",
    });
    expect(row!.unit_cost).toBe(333);
    expect(h.db.rows("photo_uploads")).toHaveLength(1);
    expect(h.db.rows("photo_uploads")[0]).toMatchObject({
      id,
      local_path: "file:///docs/purchase-photos/a.jpg",
      storage_path: row!.photo_path,
      status: "pending",
      attempts: 0,
      error_code: null,
      error_message: null,
    });
    const queue = h.db.rows("ps_crud");
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({
      op: "PUT",
      tbl: "purchase_submissions",
      row_id: id,
    });
  });

  it("B2: with gps null both GPS columns are null", async () => {
    const h = makeHarness();
    const id = await h.layer.submissions.recordMakola(input(h, {}) as never);
    expect(id).toMatch(UUID_V4);
    const id2 = await h.layer.submissions.recordMakola({
      ...input(h),
      photo: { ...input(h).photo, gps: null },
    });
    const row = h.db.rows("purchase_submissions").find((r) => r.id === id2)!;
    expect(row.gps_latitude).toBeNull();
    expect(row.gps_longitude).toBeNull();
  });

  it.each([
    [10, 4, 3],
    [1, 3, 0],
    [9007199254740991, 1, 9007199254740991],
    [1000, 3, 333],
    [2000, 3, 667],
  ])(
    "B2: total %d, quantity %d gives unit_cost %d",
    async (total, qty, cost) => {
      const h = makeHarness();
      const id = await h.layer.submissions.recordMakola(
        input(h, { totalPaid: total, quantity: qty }) as never,
      );
      const row = h.db.rows("purchase_submissions").find((r) => r.id === id)!;
      expect(row.unit_cost).toBe(cost);
      expect(row.total_paid).toBe(total);
    },
  );

  const bad: [string, (h: ReturnType<typeof makeHarness>) => object][] = [
    ["quantity 0", () => ({ quantity: 0 })],
    ["quantity 1.5", () => ({ quantity: 1.5 })],
    ["quantity -1", () => ({ quantity: -1 })],
    ["total paid -1", () => ({ totalPaid: -1 })],
    ["total paid 1.5", () => ({ totalPaid: 1.5 })],
    ["item id not a UUID", () => ({ itemId: "milk" })],
    [
      "blank photo path",
      () => ({ photo: { path: "  ", capturedAt: PHOTO_TIME, gps: GPS } }),
    ],
    [
      "photo path without file://",
      () => ({
        photo: { path: "/data/a.jpg", capturedAt: PHOTO_TIME, gps: GPS },
      }),
    ],
    [
      "capturedAt not ISO",
      (h) => ({
        photo: { path: input(h).photo.path, capturedAt: "today", gps: GPS },
      }),
    ],
    [
      "latitude 91",
      (h) => ({
        photo: {
          path: input(h).photo.path,
          capturedAt: PHOTO_TIME,
          gps: { latitude: 91, longitude: 0 },
        },
      }),
    ],
    [
      "NaN in one gps value",
      (h) => ({
        photo: {
          path: input(h).photo.path,
          capturedAt: PHOTO_TIME,
          gps: { latitude: 5, longitude: Number.NaN },
        },
      }),
    ],
    ["missing photo", () => ({ photo: undefined })],
  ];
  it.each(bad)(
    "B3: %s throws ValidationError and writes nothing",
    async (_name, make) => {
      const h = makeHarness();
      const before = h.db.snapshot();
      await expect(
        h.layer.submissions.recordMakola({
          ...input(h),
          ...make(h),
        } as never),
      ).rejects.toBeInstanceOf(ValidationError);
      expect(h.db.snapshot()).toEqual(before);
    },
  );

  it("B4: a second recordMakola with an existing id throws and leaves one row in each table", async () => {
    const h = makeHarness();
    const id = idN(1);
    await h.layer.submissions.recordMakola({ ...input(h), id });
    await expect(
      h.layer.submissions.recordMakola({ ...input(h), id }),
    ).rejects.toThrow();
    expect(h.db.rows("purchase_submissions")).toHaveLength(1);
    expect(h.db.rows("photo_uploads")).toHaveLength(1);
  });

  it("B5: every returned id is a UUID v4 and two calls never share one", async () => {
    const h = makeHarness();
    const a = await h.layer.submissions.recordMakola(input(h) as never);
    const b = await h.layer.submissions.recordMakola(input(h) as never);
    expect(a).toMatch(UUID_V4);
    expect(b).toMatch(UUID_V4);
    expect(a).not.toBe(b);
  });

  it("B6: total paid 0 is accepted by the data layer", async () => {
    const h = makeHarness();
    const id = await h.layer.submissions.recordMakola(
      input(h, { totalPaid: 0 }) as never,
    );
    const row = h.db.rows("purchase_submissions").find((r) => r.id === id)!;
    expect(row.total_paid).toBe(0);
    expect(row.unit_cost).toBe(0);
  });

  it.each(["pending", "uploading", "uploaded", "failed"] as const)(
    "B7: a photo path already named by a %s row throws ValidationError, nothing written",
    async (status) => {
      const h = makeHarness();
      const path = photoUri("shared");
      h.files.add(path);
      seedPhotoUpload(h.db, {
        id: randomUUID(),
        storagePath: `${USER_A}/old.jpg`,
        localPath: path,
        status,
      });
      const before = h.db.snapshot();
      await expect(
        h.layer.submissions.recordMakola({
          ...input(h),
          photo: { path, capturedAt: PHOTO_TIME, gps: GPS },
        }),
      ).rejects.toBeInstanceOf(ValidationError);
      expect(h.db.snapshot()).toEqual(before);
    },
  );

  it("B7: on a database owned by another user it throws DifferentUserError, nothing written", async () => {
    const b = makeHarness({ userId: USER_B });
    await b.layer.connect();
    const a = makeHarness({ userId: USER_A, db: b.db });
    const before = b.db.snapshot();
    await expect(
      a.layer.submissions.recordMakola(input(a) as never),
    ).rejects.toBeInstanceOf(DifferentUserError);
    expect(b.db.snapshot()).toEqual(before);
  });

  it("B7: without photoFiles it throws and writes nothing", async () => {
    const db = new FakeDatabase();
    const server = new FakeServer();
    const layer = createDataLayer({
      db,
      session: new FakeSession(USER_A),
      fetch: server.fetch,
      supabaseUrl: SUPABASE_URL,
      supabaseAnonKey: "anon-key",
      powersyncUrl: "http://powersync.test",
    });
    const before = db.snapshot();
    await expect(
      layer.submissions.recordMakola({
        itemId: randomUUID(),
        quantity: 1,
        totalPaid: 1,
        photo: { path: photoUri("a"), capturedAt: PHOTO_TIME, gps: null },
      }),
    ).rejects.toThrow("photoFiles");
    expect(db.snapshot()).toEqual(before);
    // and no runner: connect works and sends nothing
    await layer.connect();
    expect(server.requests).toHaveLength(0);
  });
});

describe("G. photoUploads.watch", () => {
  it("G1: calls back now and after each status change, then stops after unsubscribe", async () => {
    const h = makeHarness();
    const seen: string[] = [];
    const rowsSeen: unknown[] = [];
    const stop = h.layer.photoUploads.watch((rows) => {
      rowsSeen.push(rows);
      seen.push(rows.map((r) => r.status).join(",") || "(empty)");
    });
    await flush();
    expect(seen).toEqual(["(empty)"]);

    const rec = await recordMakola(h, { n: 1 });
    await h.layer.connect();
    await until(() => seen[seen.length - 1] === "uploaded");
    const unique = seen.filter((s, i) => s !== seen[i - 1]);
    expect(unique).toEqual(["(empty)", "pending", "uploading", "uploaded"]);
    expect(rowsSeen[rowsSeen.length - 1]).toEqual([
      {
        id: rec.id,
        status: "uploaded",
        attempts: 1,
        errorCode: null,
        errorMessage: null,
        createdAt: "2026-11-14T10:00:00.000Z",
      },
    ]);

    stop();
    const count = seen.length;
    await recordMakola(h, { n: 2 });
    await flush();
    expect(seen).toHaveLength(count);
  });

  it("G1: a permanent failure is reported with its code and message", async () => {
    const h = makeHarness();
    const seen: unknown[][] = [];
    h.layer.photoUploads.watch((rows) => seen.push(rows));
    h.server.failNext((r) => r.path.startsWith("storage/"), {
      status: 400,
      body: {
        statusCode: "413",
        error: "Payload too large",
        message: "The object exceeded the maximum allowed size",
      },
    });
    await recordMakola(h, { n: 1 });
    await h.layer.connect();
    await until(
      () =>
        (seen[seen.length - 1] as { status: string }[] | undefined)?.[0]
          ?.status === "failed",
    );
    expect(seen[seen.length - 1]).toEqual([
      expect.objectContaining({
        status: "failed",
        attempts: 1,
        errorCode: "413",
        errorMessage: "The object exceeded the maximum allowed size",
      }),
    ]);
  });
});
