import { randomUUID } from "node:crypto";
import {
  USER_A,
  USER_B,
  SUPABASE_URL,
  makeHarness,
  seedPhotoUpload,
} from "./testing/harness";
import {
  BYTES,
  flush,
  idN,
  isStorage,
  photoRow,
  photoUri,
  recordMakola,
  statusOf,
  storageError,
  until,
  untilStatus,
} from "./testing/photo-helpers";

const FAKE_TIMERS = {
  doNotFake: ["nextTick", "queueMicrotask", "setImmediate"],
} satisfies Parameters<typeof jest.useFakeTimers>[0];

beforeEach(() => {
  jest.useFakeTimers(FAKE_TIMERS);
});
afterEach(() => {
  jest.useRealTimers();
});

const RLS = storageError("403", "new row violates row-level security policy");
const storageRequests = (h: ReturnType<typeof makeHarness>) =>
  h.server.requests.filter(isStorage);

describe("C. the request", () => {
  it("C1: is exactly one POST with three headers and the file bytes (no x-upsert)", async () => {
    const h = makeHarness();
    const rec = await recordMakola(h, { n: 1, bytes: BYTES });
    await h.layer.connect();
    await untilStatus(h.db, rec.id, "uploaded");

    expect(h.server.requests).toHaveLength(1);
    const req = h.server.requests[0]!;
    expect(req.method).toBe("POST");
    expect(req.url).toBe(
      `${SUPABASE_URL}/storage/v1/object/purchase-photos/${USER_A}/${rec.id}.jpg`,
    );
    expect(req.headers).toEqual({
      apikey: "anon-key",
      Authorization: "Bearer token-1",
      "Content-Type": "image/jpeg",
    });
    expect(Array.from(req.bytes!)).toEqual(Array.from(BYTES));
    expect(h.server.objects[`${USER_A}/${rec.id}.jpg`]).toBeDefined();
  });

  it("C2: HTTP 200 goes pending, uploading, uploaded; attempts 1; the file is deleted", async () => {
    const h = makeHarness();
    const rec = await recordMakola(h, { n: 1 });
    const seen: string[] = [];
    h.layer.photoUploads.watch((rows) => {
      const s = rows[0]?.status;
      if (s !== undefined && seen[seen.length - 1] !== s) seen.push(s);
    });
    await h.layer.connect();
    await untilStatus(h.db, rec.id, "uploaded");
    expect(seen).toEqual(["pending", "uploading", "uploaded"]);
    expect(photoRow(h.db, rec.id)).toMatchObject({
      attempts: 1,
      error_code: null,
      error_message: null,
    });
    expect(h.files.has(rec.uri)).toBe(false);
  });

  it("C2: HTTP 200 with an HTML body is transient, not uploaded, and the file stays", async () => {
    const h = makeHarness();
    h.server.failNext(isStorage, {
      status: 200,
      text: "<html>Please log in to the Wi-Fi</html>",
    });
    const rec = await recordMakola(h, { n: 1 });
    await h.layer.connect();
    await until(() => storageRequests(h).length === 1);
    await flush();
    expect(photoRow(h.db, rec.id)).toMatchObject({
      status: "pending",
      attempts: 1,
    });
    expect(h.files.has(rec.uri)).toBe(true);
    expect(Object.keys(h.server.objects)).toHaveLength(0);
    await jest.advanceTimersByTimeAsync(5000);
    await untilStatus(h.db, rec.id, "uploaded");
  });

  it("C3: a 409 Duplicate (HTTP 400 body) ends uploaded with the file deleted", async () => {
    const h = makeHarness();
    h.server.failNext(
      isStorage,
      storageError("409", "The resource already exists"),
    );
    const rec = await recordMakola(h, { n: 1 });
    await h.layer.connect();
    await untilStatus(h.db, rec.id, "uploaded");
    expect(h.files.has(rec.uri)).toBe(false);
  });

  it("C3: a plain HTTP 409 ends uploaded with the file deleted", async () => {
    const h = makeHarness();
    h.server.failNext(isStorage, { status: 409 });
    const rec = await recordMakola(h, { n: 1 });
    await h.layer.connect();
    await untilStatus(h.db, rec.id, "uploaded");
    expect(h.files.has(rec.uri)).toBe(false);
  });

  it("C3: a lost response then the retry gives one object on the server and uploaded", async () => {
    const h = makeHarness();
    h.server.failNext(isStorage, "lost");
    const rec = await recordMakola(h, { n: 1 });
    await h.layer.connect();
    await until(() => storageRequests(h).length === 1);
    await flush();
    expect(Object.keys(h.server.objects)).toHaveLength(1); // stored, client saw an error
    expect(statusOf(h.db, rec.id)).toBe("pending");
    await jest.advanceTimersByTimeAsync(5000);
    await untilStatus(h.db, rec.id, "uploaded"); // the retry got 409
    expect(storageRequests(h)).toHaveLength(2);
    expect(Object.keys(h.server.objects)).toHaveLength(1);
    expect(h.files.has(rec.uri)).toBe(false);
  });
});

describe("C. transient outcomes", () => {
  type Setup = (h: ReturnType<typeof makeHarness>) => void;
  const answer =
    (
      a: Parameters<ReturnType<typeof makeHarness>["server"]["failNext"]>[1],
    ): Setup =>
    (h) =>
      h.server.failNext(isStorage, a);
  const cases: [string, Setup][] = [
    ["fetch throws", answer("throw")],
    ["HTTP 408", answer({ status: 408 })],
    ["HTTP 429", answer({ status: 429 })],
    ["HTTP 500", answer({ status: 500 })],
    ["HTTP 503", answer({ status: 503, text: "<html>unavailable</html>" })],
    [
      "HTTP 400 with body statusCode '500'",
      answer(storageError("500", "boom")),
    ],
    ["a non-JSON body", answer({ status: 400, text: "gateway page" })],
    ["JSON of an unknown shape", answer({ status: 400, body: { oops: true } })],
    ["body statusCode as the number 503", answer(storageError(503, "busy"))],
    [
      "getAccessToken rejecting",
      (h) => {
        let calls = 0;
        h.session.getAccessToken = async () => {
          if (calls++ === 0) throw new Error("token store unavailable");
          return "token-1";
        };
      },
    ],
    [
      "refresh rejecting after a 401",
      (h) => {
        h.server.failNext(isStorage, { status: 401 });
        let calls = 0;
        h.session.refresh = async () => {
          if (calls++ === 0) throw new Error("refresh failed");
        };
      },
    ],
  ];
  it.each(cases)(
    "C4: %s leaves the row pending, attempts +1, the file present, and uploads on the next pass",
    async (_name, setup) => {
      const h = makeHarness();
      setup(h);
      const rec = await recordMakola(h, { n: 1 });
      await h.layer.connect();
      await until(
        () =>
          (photoRow(h.db, rec.id)?.attempts as number) >= 1 &&
          statusOf(h.db, rec.id) === "pending",
      );
      await flush();
      expect(photoRow(h.db, rec.id)).toMatchObject({
        status: "pending",
        attempts: 1,
        error_code: null,
      });
      expect(h.files.has(rec.uri)).toBe(true);

      await jest.advanceTimersByTimeAsync(5000);
      await untilStatus(h.db, rec.id, "uploaded");
      expect(photoRow(h.db, rec.id)!.attempts).toBe(2);
      expect(h.files.has(rec.uri)).toBe(false);
    },
  );

  it("C4: a request with no answer is aborted after 120 s and the row is pending", async () => {
    const h = makeHarness();
    h.server.failNext(isStorage, "hang");
    const rec = await recordMakola(h, { n: 1 });
    await h.layer.connect();
    await untilStatus(h.db, rec.id, "uploading");

    await jest.advanceTimersByTimeAsync(119_999);
    expect(statusOf(h.db, rec.id)).toBe("uploading");
    await jest.advanceTimersByTimeAsync(1);
    await untilStatus(h.db, rec.id, "pending");
    expect(photoRow(h.db, rec.id)!.attempts).toBe(1);
    expect(h.files.has(rec.uri)).toBe(true);

    await jest.advanceTimersByTimeAsync(5000);
    await untilStatus(h.db, rec.id, "uploaded");
  });
});

describe("C. retry delays", () => {
  it("C5: 5 s, 15 s, 30 s, 60 s, 300 s, 300 s again, and a success resets to 5 s", async () => {
    const h = makeHarness();
    h.server.failNext(isStorage, "throw", 6);
    const rec = await recordMakola(h, { n: 1 });
    await h.layer.connect();
    await until(() => storageRequests(h).length === 1);

    let expected = 1;
    for (const delay of [5, 15, 30, 60, 300, 300]) {
      await jest.advanceTimersByTimeAsync(delay * 1000 - 1);
      expect(storageRequests(h)).toHaveLength(expected);
      await jest.advanceTimersByTimeAsync(1);
      expected++;
      await until(() => storageRequests(h).length === expected);
      await flush();
    }
    // the 7th request succeeded
    expect(statusOf(h.db, rec.id)).toBe("uploaded");

    // a success reset the sequence: the next failure waits 5 s again
    h.server.failNext(isStorage, "throw", 1);
    const second = await recordMakola(h, { n: 2 });
    await until(() => storageRequests(h).length === expected + 1);
    await flush();
    expect(statusOf(h.db, second.id)).toBe("pending");
    await jest.advanceTimersByTimeAsync(4999);
    expect(storageRequests(h)).toHaveLength(expected + 1);
    await jest.advanceTimersByTimeAsync(1);
    await untilStatus(h.db, second.id, "uploaded");
  });
});

describe("C. permanent outcomes", () => {
  const cases: [
    string,
    Parameters<ReturnType<typeof makeHarness>["server"]["failNext"]>[1],
    string,
    string,
  ][] = [
    ["403", RLS, "403", "new row violates row-level security policy"],
    [
      "413",
      storageError("413", "The object exceeded the maximum allowed size"),
      "413",
      "The object exceeded the maximum allowed size",
    ],
    [
      "415",
      storageError("415", "mime type not supported"),
      "415",
      "mime type not supported",
    ],
    ["404", storageError("404", "Bucket not found"), "404", "Bucket not found"],
    ["400", storageError("400", "Invalid key"), "400", "Invalid key"],
    ["a numeric 413", storageError(413, "too big"), "413", "too big"],
    ["HTTP 413 with an empty body", { status: 413 }, "413", "HTTP 413"],
    ["HTTP 422 without a body", { status: 422 }, "422", "HTTP 422"],
  ];
  it.each(cases)(
    "C6: %s ends failed, keeps the file, sends no second request, and the pass goes on",
    async (_name, scripted, code, message) => {
      const h = makeHarness();
      h.server.failNext(isStorage, scripted);
      const first = await recordMakola(h, { n: 1, id: idN(1) });
      const second = await recordMakola(h, { n: 2, id: idN(2) });
      await h.layer.connect();
      await untilStatus(h.db, second.id, "uploaded");

      expect(photoRow(h.db, first.id)).toMatchObject({
        status: "failed",
        error_code: code,
        error_message: message,
        attempts: 1,
      });
      expect(h.files.has(first.uri)).toBe(true);
      expect(storageRequests(h)).toHaveLength(2);
      await jest.advanceTimersByTimeAsync(600_000);
      expect(storageRequests(h)).toHaveLength(2);
      expect(statusOf(h.db, first.id)).toBe("failed");
    },
  );
});

describe("C. checks before the request", () => {
  it("C7: a missing local file is failed file_missing with no request and attempts 0", async () => {
    const h = makeHarness();
    const rec = await recordMakola(h, { n: 1 });
    h.files.delete(rec.uri);
    await h.layer.connect();
    await untilStatus(h.db, rec.id, "failed");
    expect(photoRow(h.db, rec.id)).toMatchObject({
      error_code: "file_missing",
      attempts: 0,
    });
    expect(h.server.requests).toHaveLength(0);
  });

  it("C7: 5242881 bytes is file_too_large without a request; 5242880 is uploaded", async () => {
    const h = makeHarness();
    const big = await recordMakola(h, { n: 1, id: idN(1), bytes: 5242881 });
    const edge = await recordMakola(h, { n: 2, id: idN(2), bytes: 5242880 });
    await h.layer.connect();
    await untilStatus(h.db, edge.id, "uploaded");
    expect(photoRow(h.db, big.id)).toMatchObject({
      status: "failed",
      error_code: "file_too_large",
      attempts: 0,
    });
    expect(storageRequests(h)).toHaveLength(1);
    expect(h.server.objects[edge.storagePath]!.bytes).toHaveLength(5242880);
  });

  it("C7: an empty file is file_empty with no request", async () => {
    const h = makeHarness();
    const rec = await recordMakola(h, { n: 1, bytes: new Uint8Array(0) });
    await h.layer.connect();
    await untilStatus(h.db, rec.id, "failed");
    expect(photoRow(h.db, rec.id)).toMatchObject({
      error_code: "file_empty",
      attempts: 0,
    });
    expect(h.server.requests).toHaveLength(0);
  });
});

describe("C. authentication", () => {
  it("C8: a 401 refreshes once, resends with the new token and ends uploaded (attempts 2)", async () => {
    const h = makeHarness();
    h.session.token = "stale";
    h.session.tokenAfterRefresh = "token-1";
    const rec = await recordMakola(h, { n: 1 });
    await h.layer.connect();
    await untilStatus(h.db, rec.id, "uploaded");
    expect(h.session.refreshCalls).toBe(1);
    expect(photoRow(h.db, rec.id)!.attempts).toBe(2);
    expect(storageRequests(h).map((r) => r.headers.Authorization)).toEqual([
      "Bearer stale",
      "Bearer token-1",
    ]);
  });

  it("C8: a 401 that persists leaves the row pending (never failed), attempts 2, one refresh per pass", async () => {
    const h = makeHarness();
    h.server.failNext(isStorage, { status: 401 }, 2);
    const rec = await recordMakola(h, { n: 1 });
    await h.layer.connect();
    await until(() => storageRequests(h).length === 2);
    await flush();
    expect(photoRow(h.db, rec.id)).toMatchObject({
      status: "pending",
      attempts: 2,
      error_code: null,
    });
    expect(h.session.refreshCalls).toBe(1);
  });

  it.each([
    [
      "HTTP 400 body error InvalidJWT",
      {
        status: 400,
        body: { statusCode: "400", error: "InvalidJWT", message: "bad" },
      },
    ],
    [
      "403 Invalid Compact JWS",
      {
        status: 400,
        body: {
          statusCode: "403",
          error: "Unauthorized",
          message: "Invalid Compact JWS",
        },
      },
    ],
    [
      "InvalidJWT exp claim",
      {
        status: 400,
        body: {
          statusCode: "400",
          error: "InvalidJWT",
          message: '"exp" claim timestamp check failed',
        },
      },
    ],
    ["body statusCode 401", storageError("401", "Unauthorized")],
  ])("C8: %s takes the refresh path and then uploads", async (_n, scripted) => {
    const h = makeHarness();
    h.server.failNext(isStorage, scripted);
    const rec = await recordMakola(h, { n: 1 });
    await h.layer.connect();
    await untilStatus(h.db, rec.id, "uploaded");
    expect(h.session.refreshCalls).toBe(1);
    expect(photoRow(h.db, rec.id)!.attempts).toBe(2);
  });

  it("C8: 403 with a row-level security message is failed and does not refresh", async () => {
    const h = makeHarness();
    h.server.failNext(isStorage, RLS);
    const rec = await recordMakola(h, { n: 1 });
    await h.layer.connect();
    await untilStatus(h.db, rec.id, "failed");
    expect(h.session.refreshCalls).toBe(0);
    expect(photoRow(h.db, rec.id)!.error_code).toBe("403");
  });
});

describe("C. order and single flight", () => {
  it("C9: three rows go oldest first, one request at a time", async () => {
    let tick = 0;
    const h = makeHarness({
      now: () => new Date(Date.UTC(2026, 10, 14, 10, 0, tick++)).toISOString(),
    });
    // created oldest first by call order, but ids sort the other way round
    const a = await recordMakola(h, { n: 1, id: idN(3) });
    const b = await recordMakola(h, { n: 2, id: idN(2) });
    const c = await recordMakola(h, { n: 3, id: idN(1) });
    await h.layer.connect();
    await untilStatus(h.db, c.id, "uploaded");
    expect(storageRequests(h).map((r) => r.url.split("/").pop())).toEqual([
      `${a.id}.jpg`,
      `${b.id}.jpg`,
      `${c.id}.jpg`,
    ]);
    expect(h.server.maxInFlight).toBe(1);
  });

  it("C9: two nudges in the same tick make no second request for a row", async () => {
    const h = makeHarness();
    await h.layer.connect();
    const [a, b] = await Promise.all([
      recordMakola(h, { n: 1 }),
      recordMakola(h, { n: 2 }),
    ]);
    await untilStatus(h.db, a.id, "uploaded");
    await untilStatus(h.db, b.id, "uploaded");
    h.db.setStatus({ connected: true, lastSyncedAt: null });
    await flush();
    expect(storageRequests(h)).toHaveLength(2);
    expect(h.server.maxInFlight).toBe(1);
  });

  it("C9: a transient failure of the first row ends the pass", async () => {
    const h = makeHarness();
    h.server.failNext(isStorage, "throw");
    const first = await recordMakola(h, { n: 1, id: idN(1) });
    const second = await recordMakola(h, { n: 2, id: idN(2) });
    await h.layer.connect();
    await until(() => storageRequests(h).length === 1);
    await flush();
    expect(storageRequests(h)).toHaveLength(1);
    expect(statusOf(h.db, second.id)).toBe("pending");
    await jest.advanceTimersByTimeAsync(5000);
    await untilStatus(h.db, second.id, "uploaded");
    expect(statusOf(h.db, first.id)).toBe("uploaded");
    expect(storageRequests(h)).toHaveLength(3);
  });
});

describe("C. restart", () => {
  it("C10: a row left in uploading is reset to pending when the runner starts (and then uploads)", async () => {
    const h = makeHarness();
    h.server.failNext(isStorage, "throw");
    const rec = await recordMakola(h, { n: 1 });
    await h.db.execute(
      "UPDATE photo_uploads SET status = 'uploading', attempts = 1",
    );
    await h.layer.connect();
    await until(() => storageRequests(h).length === 1);
    await flush();
    // only a pending row is picked up, so the reset happened
    expect(photoRow(h.db, rec.id)).toMatchObject({
      status: "pending",
      attempts: 2,
    });
  });

  it("C10: an uploaded row whose file still exists has the file deleted at start", async () => {
    const h = makeHarness();
    const id = randomUUID();
    const uri = h.files.add(photoUri("left-over"));
    seedPhotoUpload(h.db, {
      id,
      storagePath: `${USER_A}/${id}.jpg`,
      localPath: uri,
    });
    await h.layer.connect();
    expect(h.files.has(uri)).toBe(false);
    expect(photoRow(h.db, id)).toBeDefined();
  });

  it("C10: purge: 30 days and 1 second is deleted, 29 days is kept (queue empty)", async () => {
    const h = makeHarness();
    const old = randomUUID();
    const recent = randomUUID();
    seedPhotoUpload(h.db, {
      id: old,
      storagePath: `${USER_A}/${old}.jpg`,
      updatedAt: "2026-10-15T09:59:59.000Z",
    });
    seedPhotoUpload(h.db, {
      id: recent,
      storagePath: `${USER_A}/${recent}.jpg`,
      updatedAt: "2026-10-16T10:00:00.000Z",
    });
    await h.layer.connect();
    expect(photoRow(h.db, old)).toBeUndefined();
    expect(photoRow(h.db, recent)).toBeDefined();
  });

  it("C10: the 30 day old row is kept while the upload queue holds an entry", async () => {
    const h = makeHarness();
    const old = randomUUID();
    seedPhotoUpload(h.db, {
      id: old,
      storagePath: `${USER_A}/${old}.jpg`,
      updatedAt: "2026-10-15T09:59:59.000Z",
    });
    await h.layer.submissions.record({
      mode: "melchior",
      itemId: randomUUID(),
      quantity: 1,
      unitCost: 100,
    });
    expect(await h.layer.pendingCount()).toBe(1);
    await h.layer.connect();
    expect(photoRow(h.db, old)).toBeDefined();
  });
});

describe("C. start, stop, triggers", () => {
  it("C11: two connect() calls make one runner (one listener, one request)", async () => {
    const h = makeHarness();
    const listen = jest.spyOn(h.db, "onStatusChange");
    const rec = await recordMakola(h, { n: 1 });
    await Promise.all([h.layer.connect(), h.layer.connect()]);
    await h.layer.connect();
    await untilStatus(h.db, rec.id, "uploaded");
    await flush();
    expect(listen).toHaveBeenCalledTimes(1);
    expect(storageRequests(h)).toHaveLength(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it("C11: connect() after clearLocalData starts the runner again", async () => {
    const h = makeHarness();
    await h.layer.connect();
    await h.layer.clearLocalData();
    await h.layer.connect();
    const rec = await recordMakola(h, { n: 1 });
    await untilStatus(h.db, rec.id, "uploaded");
  });

  it("C12: clearLocalData while a request is in flight waits for it, then leaves nothing behind", async () => {
    const h = makeHarness();
    h.server.failNext(isStorage, "hang");
    const rec = await recordMakola(h, { n: 1 });
    await h.layer.connect();
    await untilStatus(h.db, rec.id, "uploading");

    let cleared = false;
    const clearing = h.layer
      .clearLocalData({ discardPending: true })
      .then(() => {
        cleared = true;
      });
    await flush();
    expect(cleared).toBe(false); // waiting for the request

    await jest.advanceTimersByTimeAsync(120_000);
    await clearing;
    expect(h.db.rows("photo_uploads")).toHaveLength(0);
    expect(h.db.rows("failed_uploads")).toHaveLength(0);
    expect(h.db.rows("local_meta")).toHaveLength(0);
    expect(h.files.has(rec.uri)).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
    await jest.advanceTimersByTimeAsync(600_000);
    h.db.setStatus({ connected: false, lastSyncedAt: null });
    h.db.setStatus({ connected: true, lastSyncedAt: null });
    await flush();
    expect(storageRequests(h)).toHaveLength(1);
    expect(h.db.rows("photo_uploads")).toHaveLength(0);
  });

  it("C13: with fetch failing the row stays pending; connected false to true runs a pass at once", async () => {
    const h = makeHarness();
    h.server.failNext(isStorage, "throw");
    const rec = await recordMakola(h, { n: 1 });
    await h.layer.connect();
    await until(() => storageRequests(h).length === 1);
    await flush();
    expect(statusOf(h.db, rec.id)).toBe("pending");

    h.db.setStatus({ connected: true, lastSyncedAt: null }); // no timer advance
    await untilStatus(h.db, rec.id, "uploaded");
    expect(storageRequests(h)).toHaveLength(2);
  });

  it("C14: nothing runs before connect(); after clearLocalData no timer is left and no request is made", async () => {
    const h = makeHarness();
    const rec = await recordMakola(h, { n: 1 });
    h.db.setStatus({ connected: true, lastSyncedAt: null });
    await jest.advanceTimersByTimeAsync(600_000);
    expect(h.server.requests).toHaveLength(0);
    expect(statusOf(h.db, rec.id)).toBe("pending");

    h.server.failNext(isStorage, "throw");
    await h.layer.connect();
    await until(() => storageRequests(h).length === 1);
    await flush();
    expect(jest.getTimerCount()).toBeGreaterThan(0); // the retry timer
    await h.layer.clearLocalData({ discardPending: true });
    expect(jest.getTimerCount()).toBe(0);
    await jest.advanceTimersByTimeAsync(600_000);
    expect(storageRequests(h)).toHaveLength(1);
  });

  it("C14: with a session whose user is not the stored owner no request is made", async () => {
    const h = makeHarness();
    await h.layer.connect(); // stores USER_A
    const id = randomUUID();
    seedPhotoUpload(h.db, {
      id,
      storagePath: `${USER_B}/${id}.jpg`,
      status: "pending",
    });
    h.files.add(photoUri(id));
    h.session.userId = USER_B;
    h.db.setStatus({ connected: true, lastSyncedAt: null });
    await jest.advanceTimersByTimeAsync(600_000);
    expect(h.server.requests).toHaveLength(0);
    expect(statusOf(h.db, id)).toBe("pending");
  });
});
