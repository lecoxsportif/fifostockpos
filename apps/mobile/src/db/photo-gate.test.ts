import { randomUUID } from "node:crypto";
import {
  PendingUploadsError,
  PhotoFileMissingError,
  TransientUploadError,
  ValidationError,
} from "./errors";
import type { FailedUploadRow } from "./connector";
import {
  USER_A,
  USER_B,
  UUID_V4,
  makeHarness,
  seedItems,
  seedPhotoUpload,
} from "./testing/harness";
import {
  GPS,
  PHOTO_TIME,
  flush,
  isStorage,
  photoRow,
  recordMakola,
  statusOf,
  storageError,
  until,
  untilStatus,
  urlPath,
} from "./testing/photo-helpers";

beforeEach(() => {
  jest.useFakeTimers({
    doNotFake: ["nextTick", "queueMicrotask", "setImmediate"],
  });
});
afterEach(() => {
  jest.useRealTimers();
});

type H = ReturnType<typeof makeHarness>;
const upload = (h: H) => h.layer.connector.uploadData(h.db);
const rest = (h: H) => h.server.requests.filter((r) => !isStorage(r));
const RLS = storageError("403", "new row violates row-level security policy");

const melchior = (h: H) =>
  h.layer.submissions.record({
    mode: "melchior",
    itemId: randomUUID(),
    quantity: 5,
    unitCost: 1000,
    gpsLatitude: 5.6,
    gpsLongitude: -0.19,
  });

describe("D. the gate", () => {
  it("D1: with the photo pending, uploadData throws, sends nothing, completes nothing", async () => {
    const h = makeHarness();
    await recordMakola(h, { n: 1 });
    await expect(upload(h)).rejects.toBeInstanceOf(TransientUploadError);
    expect(rest(h)).toHaveLength(0);
    expect(await h.layer.pendingCount()).toBe(1);
  });

  it("D1: the same while the photo is uploading", async () => {
    const h = makeHarness();
    const rec = await recordMakola(h, { n: 1 });
    await h.db.execute("UPDATE photo_uploads SET status = 'uploading'");
    await expect(upload(h)).rejects.toBeInstanceOf(TransientUploadError);
    expect(await h.layer.pendingCount()).toBe(1);
    expect(photoRow(h.db, rec.id)!.status).toBe("uploading");
  });

  it("D2: airplane mode: both stay queued, then the photo goes first and the submission follows", async () => {
    const h = makeHarness();
    h.server.failNext(() => true, "throw", 1); // offline
    const rec = await recordMakola(h, { n: 1 });
    await h.layer.connect();
    await until(() => h.server.requests.length === 1);
    await flush();
    expect(await h.layer.pendingCount()).toBe(1);
    expect(statusOf(h.db, rec.id)).toBe("pending");
    await expect(upload(h)).rejects.toBeInstanceOf(TransientUploadError);

    // the connection returns
    h.server.requests.length = 0;
    await jest.advanceTimersByTimeAsync(5000);
    await untilStatus(h.db, rec.id, "uploaded");
    await upload(h);

    expect(h.server.requests.map(urlPath)).toEqual([
      `POST /storage/v1/object/purchase-photos/${USER_A}/${rec.id}.jpg`,
      "POST /rest/v1/purchase_submissions?on_conflict=id",
    ]);
    expect(await h.layer.pendingCount()).toBe(0);
    expect(Object.keys(h.server.objects)).toEqual([`${USER_A}/${rec.id}.jpg`]);
    const submissions = h.server.rowsOf("purchase_submissions");
    expect(submissions).toHaveLength(1);
    expect(submissions[0]!.photo_path).toBe(`${USER_A}/${rec.id}.jpg`);
    expect(h.files.has(rec.uri)).toBe(false);
  });

  it("D3: the submission request carries exactly the #23 column set", async () => {
    const h = makeHarness();
    const rec = await recordMakola(h, { n: 1 });
    await h.layer.connect();
    await untilStatus(h.db, rec.id, "uploaded");
    await upload(h);
    const req = rest(h)[0]!;
    expect(Object.keys(req.body).sort()).toEqual(
      [
        "id",
        "mode",
        "item_id",
        "quantity",
        "unit_cost",
        "total_paid",
        "photo_path",
        "buyer_id",
        "captured_at",
        "gps_latitude",
        "gps_longitude",
      ].sort(),
    );
    expect(req.body).toMatchObject({
      unit_cost: 333,
      total_paid: 1000,
      captured_at: PHOTO_TIME,
      gps_latitude: GPS.latitude,
      gps_longitude: GPS.longitude,
    });
  });

  it("D4: with the photo failed (403) the submission is moved aside as photo_failed and a later Melchior goes out", async () => {
    const h = makeHarness();
    h.server.failNext(isStorage, RLS);
    const rec = await recordMakola(h, { n: 1 });
    await melchior(h);
    await h.layer.connect();
    await untilStatus(h.db, rec.id, "failed");
    const notified: FailedUploadRow[][] = [];
    h.layer.onUploadFailed((rows) => notified.push(rows));

    await upload(h);

    const failed = await h.layer.failedUploads.list();
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({
      tableName: "purchase_submissions",
      recordId: rec.id,
      op: "PUT",
      reason: "photo_failed",
      errorCode: "403",
      errorMessage: "new row violates row-level security policy",
      httpStatus: null,
    });
    const payload = JSON.parse(failed[0]!.payload) as Record<string, unknown>;
    expect(payload.id).toBeUndefined(); // opData has no id; the record id is the column
    expect(payload.photo_path).toBe(rec.storagePath);
    expect(await h.layer.pendingCount()).toBe(0);
    expect(rest(h)).toHaveLength(1);
    expect(rest(h)[0]!.body.mode).toBe("melchior");
    expect(h.server.rowsOf("purchase_submissions")).toHaveLength(1);
    expect(notified).toHaveLength(1);
    expect(notified[0]).toHaveLength(1);
    expect(notified[0]![0]!.recordId).toBe(rec.id);
  });

  it("D5: no photo_uploads row, or a different storage_path, moves the entry aside as photo_missing", async () => {
    const h = makeHarness();
    // (a) a Makola written through record(): no photo row
    const viaRecord = await h.layer.submissions.record({
      mode: "makola",
      itemId: randomUUID(),
      quantity: 3,
      totalPaid: 1000,
      unitCost: 333,
      photoPath: `${USER_A}/abc.jpg`,
    });
    // (b) a photo row for another path
    const other = await h.layer.submissions.record({
      mode: "makola",
      itemId: randomUUID(),
      quantity: 3,
      totalPaid: 1000,
      unitCost: 333,
      photoPath: `${USER_A}/def.jpg`,
    });
    seedPhotoUpload(h.db, { id: other, storagePath: `${USER_A}/zzz.jpg` });

    await upload(h);

    const failed = await h.layer.failedUploads.list();
    expect(failed.map((f) => [f.recordId, f.reason, f.errorCode])).toEqual([
      [viaRecord, "photo_failed", "photo_missing"],
      [other, "photo_failed", "photo_missing"],
    ]);
    expect(rest(h)).toHaveLength(0);
    expect(await h.layer.pendingCount()).toBe(0);
  });

  it("D6: a gate failure on entry 2 of a 3-entry transaction gives photo_failed and skipped and completes it", async () => {
    const h = makeHarness();
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    await h.db.writeTransaction(async (tx) => {
      for (const [i, id] of ids.entries()) {
        const makola = i === 1;
        await tx.execute(
          `INSERT INTO purchase_submissions (id, mode, item_id, quantity, unit_cost, total_paid, photo_path, buyer_id, captured_at, status, created_at)
           VALUES (?, ?, ?, 1, 100, ?, ?, ?, ?, 'pending', ?)`,
          [
            id,
            makola ? "makola" : "melchior",
            randomUUID(),
            makola ? 100 : null,
            makola ? `${USER_A}/${id}.jpg` : null,
            USER_A,
            PHOTO_TIME,
            PHOTO_TIME,
          ],
        );
      }
    });
    expect(await h.layer.pendingCount()).toBe(3);
    await h.layer.connect(); // stores the owner

    await upload(h);

    const failed = await h.layer.failedUploads.list();
    expect(failed.map((f) => [f.recordId, f.reason])).toEqual([
      [ids[1], "photo_failed"],
      [ids[2], "skipped"],
    ]);
    expect(rest(h)).toHaveLength(1); // entry 1 was sent
    expect(await h.layer.pendingCount()).toBe(0);
  });

  it("D7: a Melchior submission is never gated; a Makola waiting for its photo holds a later Melchior back", async () => {
    const h = makeHarness();
    const rec = await recordMakola(h, { n: 1 });
    await melchior(h);
    await expect(upload(h)).rejects.toBeInstanceOf(TransientUploadError);
    expect(rest(h)).toHaveLength(0);

    await h.layer.connect();
    await untilStatus(h.db, rec.id, "uploaded");
    await upload(h);
    expect(rest(h).map((r) => r.body.mode)).toEqual(["makola", "melchior"]);
    expect(await h.layer.pendingCount()).toBe(0);
  });

  it("D7: a Melchior submission alone is sent without any photo row", async () => {
    const h = makeHarness();
    await melchior(h);
    await upload(h);
    expect(rest(h)).toHaveLength(1);
  });
});

describe("E. retry and dismiss", () => {
  async function failedPhoto(h: H, n = 1) {
    h.server.failNext(isStorage, RLS);
    const rec = await recordMakola(h, { n });
    await h.layer.connect();
    await untilStatus(h.db, rec.id, "failed");
    await upload(h);
    const [failed] = await h.layer.failedUploads.list();
    return { rec, failed: failed! };
  }

  it("E1: retryFailedPhoto makes a new submission and photo row, uploads it, and never sends the old id", async () => {
    const h = makeHarness();
    const { rec, failed } = await failedPhoto(h);
    const oldSubmission = h.db.rows("purchase_submissions")[0]!;

    const newId = await h.layer.submissions.retryFailedPhoto(failed.id);

    expect(newId).toMatch(UUID_V4);
    expect(newId).not.toBe(rec.id);
    expect(photoRow(h.db, rec.id)).toBeUndefined();
    expect(await h.layer.failedUploads.list()).toHaveLength(0);
    const sub = h.db.rows("purchase_submissions").find((r) => r.id === newId)!;
    expect(sub).toMatchObject({
      item_id: oldSubmission.item_id,
      quantity: oldSubmission.quantity,
      total_paid: oldSubmission.total_paid,
      captured_at: oldSubmission.captured_at,
      gps_latitude: oldSubmission.gps_latitude,
      gps_longitude: oldSubmission.gps_longitude,
      photo_path: `${USER_A}/${newId}.jpg`,
      status: "pending",
    });
    expect(sub.unit_cost).toBe(oldSubmission.unit_cost);
    expect(photoRow(h.db, newId)).toMatchObject({
      local_path: rec.uri,
      storage_path: `${USER_A}/${newId}.jpg`,
    });

    await untilStatus(h.db, newId, "uploaded"); // the runner was nudged
    await upload(h);
    expect(Object.keys(h.server.objects)).toEqual([`${USER_A}/${newId}.jpg`]);
    expect(h.server.rowsOf("purchase_submissions").map((r) => r.id)).toEqual([
      newId,
    ]);
    expect(h.files.has(rec.uri)).toBe(false);
  });

  it("E2: two retryFailedPhoto calls at once make exactly one new submission; the loser throws ValidationError", async () => {
    const h = makeHarness();
    const { failed } = await failedPhoto(h);
    const results = await Promise.allSettled([
      h.layer.submissions.retryFailedPhoto(failed.id),
      h.layer.submissions.retryFailedPhoto(failed.id),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    const lost = results.find(
      (r) => r.status === "rejected",
    ) as PromiseRejectedResult;
    expect(lost.reason).toBeInstanceOf(ValidationError);
    expect(h.db.rows("purchase_submissions")).toHaveLength(2); // old local row + one new
    expect(h.db.rows("photo_uploads")).toHaveLength(1);
  });

  it("E3: with the file gone it throws PhotoFileMissingError and changes nothing", async () => {
    const h = makeHarness();
    const { rec, failed } = await failedPhoto(h);
    h.files.delete(rec.uri);
    const before = h.db.snapshot();
    await expect(
      h.layer.submissions.retryFailedPhoto(failed.id),
    ).rejects.toBeInstanceOf(PhotoFileMissingError);
    expect(h.db.snapshot()).toEqual(before);
  });

  it("E3: a failed_uploads row of another reason, or an unknown id, throws ValidationError and changes nothing", async () => {
    const h = makeHarness();
    seedItems(h.db);
    await h.layer.connect();
    h.server.failNext((r) => r.path === "sales", {
      status: 403,
      body: { code: "42501", message: "rls" },
    });
    await h.layer.sales.record({
      shiftId: randomUUID(),
      paymentMethod: "cash",
      lines: [{ itemId: randomUUID(), quantity: 1, chargedUnitPrice: 10 }],
    });
    await upload(h);
    const [rejected] = await h.layer.failedUploads.list();
    expect(rejected!.reason).toBe("rejected");
    const before = h.db.snapshot();
    await expect(
      h.layer.submissions.retryFailedPhoto(rejected!.id),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      h.layer.submissions.retryFailedPhoto(randomUUID()),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(h.db.snapshot()).toEqual(before);
  });

  it("E4: dismiss on a photo_failed row deletes the local file and the photo_uploads row", async () => {
    const h = makeHarness();
    const { rec, failed } = await failedPhoto(h);
    expect(h.files.has(rec.uri)).toBe(true);
    await h.layer.failedUploads.dismiss(failed.id);
    expect(h.files.has(rec.uri)).toBe(false);
    expect(photoRow(h.db, rec.id)).toBeUndefined();
    expect(await h.layer.failedUploads.list()).toHaveLength(0);
  });

  it("E4: dismiss on a rejected row deletes only that row", async () => {
    const h = makeHarness();
    const rec = await recordMakola(h, { n: 1 }); // a photo row that must survive
    await h.db.execute(
      `INSERT INTO failed_uploads (id, table_name, record_id, op, payload, error_code, error_message, http_status, reason, failed_at)
       VALUES ('f1', 'sales', 's1', 'PUT', '{}', '42501', 'rls', 403, 'rejected', ?)`,
      [PHOTO_TIME],
    );
    await h.layer.failedUploads.dismiss("f1");
    expect(await h.layer.failedUploads.list()).toHaveLength(0);
    expect(photoRow(h.db, rec.id)).toBeDefined();
    expect(h.files.has(rec.uri)).toBe(true);
  });
});

describe("F. sign-out", () => {
  it("F1: clearLocalData while a Makola waits for its photo throws PendingUploadsError and clears nothing", async () => {
    const h = makeHarness();
    h.server.failNext(() => true, "throw", 100);
    const rec = await recordMakola(h, { n: 1 });
    await h.layer.connect();
    await until(() => h.server.requests.length >= 1);
    await flush();
    const before = h.db.snapshot();
    const error = await h.layer.clearLocalData().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PendingUploadsError);
    expect(h.db.disconnectAndClearCalls).toBe(0);
    expect(h.db.snapshot()).toEqual(before);
    expect(h.files.has(rec.uri)).toBe(true);
  });

  it("F2: after a photo failure moved the submission aside, clearLocalData deletes the kept file and empties the tables", async () => {
    const h = makeHarness();
    h.server.failNext(isStorage, RLS);
    const rec = await recordMakola(h, { n: 1 });
    await h.layer.connect();
    await untilStatus(h.db, rec.id, "failed");
    await upload(h);
    expect(await h.layer.pendingCount()).toBe(0);
    expect(h.files.has(rec.uri)).toBe(true);

    await h.layer.clearLocalData();

    expect(h.files.has(rec.uri)).toBe(false);
    for (const t of ["photo_uploads", "failed_uploads", "local_meta"]) {
      expect(h.db.rows(t)).toHaveLength(0);
    }
  });

  it("F2: the same with discardPending while the photo waits", async () => {
    const h = makeHarness();
    h.server.failNext(() => true, "throw", 100);
    const rec = await recordMakola(h, { n: 1 });
    await h.layer.connect();
    await until(() => h.server.requests.length >= 1);
    await flush();
    await h.layer.clearLocalData({ discardPending: true });
    expect(h.files.has(rec.uri)).toBe(false);
    for (const t of ["photo_uploads", "failed_uploads", "local_meta"]) {
      expect(h.db.rows(t)).toHaveLength(0);
    }
  });

  it("F2: order: the runner is stopped, then the data is cleared, then the files are deleted", async () => {
    const h = makeHarness();
    const rec = await recordMakola(h, { n: 1, bytes: new Uint8Array(0) });
    await h.layer.connect();
    await untilStatus(h.db, rec.id, "failed"); // file_empty, the file stays
    const events: string[] = [];
    const clear = h.db.disconnectAndClear.bind(h.db);
    h.db.disconnectAndClear = async () => {
      events.push(`clear(files kept: ${h.files.has(rec.uri)})`);
      await clear();
    };
    const del = h.files.delete.bind(h.files);
    h.files.delete = (uri: string) => {
      events.push(`delete(rows left: ${h.db.rows("photo_uploads").length})`);
      del(uri);
    };
    await h.layer.clearLocalData({ discardPending: true });
    expect(events).toEqual(["clear(files kept: true)", "delete(rows left: 0)"]);
  });

  it("F2: if disconnectAndClear rejects nothing is deleted", async () => {
    const h = makeHarness();
    h.server.failNext(isStorage, RLS);
    const rec = await recordMakola(h, { n: 1 });
    await h.layer.connect();
    await untilStatus(h.db, rec.id, "failed");
    await upload(h);
    h.db.failClear = new Error("sdk failed");
    await expect(h.layer.clearLocalData()).rejects.toThrow("sdk failed");
    expect(h.files.has(rec.uri)).toBe(true);
    expect(photoRow(h.db, rec.id)).toBeDefined();
  });

  it("F3: user B opening the database after A cleared sees no photo rows and no photo files of A", async () => {
    const a = makeHarness({ userId: USER_A });
    const rec = await recordMakola(a, { n: 1 });
    await a.layer.clearLocalData({ discardPending: true });

    const b = makeHarness({ userId: USER_B, db: a.db, files: a.files });
    await b.layer.connect();
    expect(b.db.rows("photo_uploads")).toHaveLength(0);
    expect(b.files.files.size).toBe(0);
    expect(b.files.has(rec.uri)).toBe(false);
  });
});
