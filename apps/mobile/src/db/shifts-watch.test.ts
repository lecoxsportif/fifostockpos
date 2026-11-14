import { SCHEMA_DEF } from "./schema-def";
import { DifferentUserError, ValidationError } from "./errors";
import type { Shift } from "./index";
import type { Row } from "./types";
import { FakeDatabase } from "./testing/fake-database";
import { USER_A, USER_B, makeHarness, settle } from "./testing/harness";

type Harness = ReturnType<typeof makeHarness>;

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const T = "2026-11-14T10:00:00.000Z";

/** A row as the sync service delivers it (no queue entry). */
function put(db: FakeDatabase, sid: string, over: Row = {}) {
  db.applyServerRows("shifts", [
    {
      id: sid,
      opened_at: T,
      opening_float: 5000,
      closed_at: null,
      counted_cash: null,
      created_at: T,
      ...over,
    },
  ]);
}

function watch(h: Harness, onError?: (e: Error) => void) {
  const calls: (Shift | null)[] = [];
  const stop = h.layer.shifts.watchCurrent((s) => calls.push(s), onError);
  return { calls, stop, last: () => calls[calls.length - 1] };
}

async function refusal(p: Promise<unknown>): Promise<ValidationError> {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(ValidationError);
  return e as ValidationError;
}

/** The owner row is already stored (concurrent first writes are #146). */
async function ownedHarness() {
  const h = makeHarness();
  await h.layer.connect();
  return h;
}

const KEYS = ["closedAt", "countedCash", "id", "openedAt", "openingFloat"];

describe("shifts.current and watchCurrent: the open row", () => {
  it("A1: the first callback is async and carries the real value, never a null first", async () => {
    const h = makeHarness();
    put(h.db, id(1));
    const w = watch(h);
    expect(w.calls).toEqual([]);
    await settle();
    expect(w.calls).toEqual([
      {
        id: id(1),
        openedAt: T,
        openingFloat: 5000,
        closedAt: null,
        countedCash: null,
      },
    ]);
    w.stop();
  });

  it("A1b: with no open row the first callback is null", async () => {
    const h = makeHarness();
    const w = watch(h);
    await settle();
    expect(w.calls).toEqual([null]);
    w.stop();
  });

  it("A2: current() and the watch pick the same row (later second, then smaller id, then the other after a close)", async () => {
    const h = makeHarness();
    const check = async (expected: string) => {
      const w = watch(h);
      await settle();
      expect((await h.layer.shifts.current())?.id).toBe(expected);
      expect(w.last()?.id).toBe(expected);
      w.stop();
    };
    // different seconds: the later wins
    put(h.db, id(1), { opened_at: "2026-11-14T10:00:00.000Z" });
    put(h.db, id(2), { opened_at: "2026-11-14T10:00:05.000Z" });
    await check(id(2));
    await h.db.execute("DELETE FROM shifts", []);
    // same second, different text formats: the smaller id wins
    put(h.db, id(4), { opened_at: "2026-11-14T10:00:00.500Z" });
    put(h.db, id(3), { opened_at: "2026-11-14 10:00:00+00" });
    await check(id(3));
    // a later synced-format row beats an earlier ISO one
    put(h.db, id(5), { opened_at: "2026-11-14 10:00:09+00" });
    await check(id(5));
    // after the winner is closed the other one is returned
    put(h.db, id(5), {
      opened_at: "2026-11-14 10:00:09+00",
      closed_at: T,
      counted_cash: 1,
    });
    await check(id(3));
  });

  it("A2b: current() and the watch use one SQL text with explicit columns and the shared ordering", async () => {
    const sqls: string[] = [];
    class Spy extends FakeDatabase {
      override watch(...a: Parameters<FakeDatabase["watch"]>) {
        sqls.push(a[0]);
        super.watch(...a);
      }
      override async getAll<R extends Row = Row>(
        sql: string,
        params?: unknown[],
      ) {
        sqls.push(sql);
        return super.getAll<R>(sql, params);
      }
    }
    const h = makeHarness({ db: new Spy() });
    await h.layer.shifts.current();
    const w = watch(h);
    await settle();
    w.stop();
    expect(sqls).toHaveLength(2);
    expect(sqls[0]).toBe(sqls[1]);
    expect(sqls[0]).toContain(
      "SELECT id, opened_at, opening_float, closed_at, counted_cash",
    );
    expect(sqls[0]).not.toContain("*");
    expect(sqls[0]).toContain(
      "ORDER BY replace(substr(opened_at, 1, 19), 'T', ' ') DESC, id",
    );
  });

  it("A3: a Shift has exactly five keys even when the table has total columns", async () => {
    const db = new FakeDatabase();
    const sqlite = (db as unknown as { sqlite: { exec(sql: string): void } })
      .sqlite;
    for (const c of [
      "expected_cash",
      "cash_variance",
      "card_total",
      "mobile_money_total",
    ])
      sqlite.exec(`ALTER TABLE shifts ADD COLUMN ${c}`);
    const h = makeHarness({ db });
    put(db, id(1), {
      expected_cash: 1,
      cash_variance: 2,
      card_total: 3,
      mobile_money_total: 4,
    });
    const w = watch(h);
    await settle();
    expect(Object.keys(w.last()!).sort()).toEqual(KEYS);
    expect(Object.keys((await h.layer.shifts.current())!).sort()).toEqual(KEYS);
    expect(Object.keys((await h.layer.shifts.get(id(1)))!).sort()).toEqual(
      KEYS,
    );
    w.stop();
  });

  it("A3b: the shifts entry of SCHEMA_DEF has exactly the cashier columns", () => {
    expect(Object.keys(SCHEMA_DEF.shifts.columns).sort()).toEqual([
      "closed_at",
      "counted_cash",
      "created_at",
      "opened_at",
      "opening_float",
    ]);
  });

  it("A4: text values from sync become integers; null counted_cash stays null", async () => {
    const h = makeHarness();
    put(h.db, id(1), { opening_float: "5000", counted_cash: "120000" });
    const got = await h.layer.shifts.get(id(1));
    expect(got!.openingFloat).toBe(5000);
    expect(got!.countedCash).toBe(120000);
    const open = makeHarness();
    put(open.db, id(2), { opening_float: "5000" });
    const w = watch(open);
    await settle();
    expect(w.last()!.openingFloat).toBe(5000);
    expect(w.last()!.countedCash).toBeNull();
    expect((await open.layer.shifts.current())!.openingFloat).toBe(5000);
    w.stop();
  });
});

describe("watchCurrent is live", () => {
  it("B1: open calls back with the shift, with no in-between null", async () => {
    // owner stored first: the fake re-runs every watcher on any write, also local_meta
    const h = await ownedHarness();
    const w = watch(h);
    await settle();
    const sid = await h.layer.shifts.open({ id: id(1), openingFloat: 5000 });
    await settle();
    expect(w.calls).toEqual([
      null,
      {
        id: sid,
        openedAt: T,
        openingFloat: 5000,
        closedAt: null,
        countedCash: null,
      },
    ]);
    w.stop();
  });

  it("B2: a queued close counts as closed: the watch gets null at once and current() is null", async () => {
    const h = makeHarness();
    const sid = await h.layer.shifts.open({ openingFloat: 5000 });
    const w = watch(h);
    await settle();
    expect(w.last()?.id).toBe(sid);
    await h.layer.shifts.close({ shiftId: sid, countedCash: 100 });
    expect(w.last()).toBeNull();
    expect(await h.layer.shifts.current()).toBeNull();
    expect(h.db.rows("ps_crud").map((r) => r.op)).toEqual(["PUT", "PATCH"]);
    w.stop();
  });

  it("B3: a server row (the cashier's other phone) makes the watch call back", async () => {
    const h = makeHarness();
    const w = watch(h);
    await settle();
    put(h.db, id(7), { opening_float: "250" });
    expect(w.last()).toMatchObject({ id: id(7), openingFloat: 250 });
    w.stop();
  });

  it("B4: clearLocalData and disconnectAndClear call back with null", async () => {
    const h = makeHarness();
    await h.layer.shifts.open({ openingFloat: 1 });
    const w = watch(h);
    await settle();
    expect(w.last()).not.toBeNull();
    await h.layer.clearLocalData({ discardPending: true });
    expect(w.last()).toBeNull();
    put(h.db, id(8));
    expect(w.last()?.id).toBe(id(8));
    await h.db.disconnectAndClear();
    expect(w.last()).toBeNull();
    w.stop();
  });

  it("B5: unsubscribe works before the first callback and twice; nothing keeps running", async () => {
    const h = makeHarness();
    const before = h.db.liveWatcherCount;
    const early = watch(h);
    early.stop();
    await settle();
    expect(early.calls).toEqual([]);
    expect(h.db.liveWatcherCount).toBe(before);

    const w = watch(h);
    await settle();
    expect(h.db.liveWatcherCount).toBe(before + 1);
    w.stop();
    expect(() => w.stop()).not.toThrow();
    expect(h.db.liveWatcherCount).toBe(before);
    const n = w.calls.length;
    put(h.db, id(1));
    await settle();
    expect(w.calls).toHaveLength(n);
  });
});

describe("watchCurrent errors", () => {
  it("C1: a read error goes to onError, not cb; the previous value stays; no throw", async () => {
    const h = makeHarness();
    put(h.db, id(1));
    const errors: Error[] = [];
    const w = watch(h, (e) => errors.push(e));
    await settle();
    const boom = new Error("read failed");
    expect(() => h.db.emitWatchError(boom)).not.toThrow();
    expect(errors).toEqual([boom]);
    expect(w.calls).toHaveLength(1);
    expect(w.last()?.id).toBe(id(1));
    w.stop();
    h.db.emitWatchError(boom);
    expect(errors).toHaveLength(1);
  });

  it("C2: without onError the error is swallowed", async () => {
    const h = makeHarness();
    const w = watch(h);
    await settle();
    expect(() => h.db.emitWatchError(new Error("x"))).not.toThrow();
    expect(w.calls).toHaveLength(1);
    w.stop();
  });

  it("C3: a row that cannot be mapped is reported to onError and cb is not called", async () => {
    class Bad extends FakeDatabase {
      override watch(...a: Parameters<FakeDatabase["watch"]>) {
        // Number(Symbol()) throws, so mapShift cannot map this row.
        a[2].onResult([{ id: "x", opening_float: Symbol("bad") } as Row]);
      }
    }
    const h = makeHarness({ db: new Bad() });
    const errors: Error[] = [];
    const w = watch(h, (e) => errors.push(e));
    expect(errors).toHaveLength(1);
    expect(w.calls).toEqual([]);
    const quiet = h.layer.shifts.watchCurrent(() => undefined);
    quiet();
  });

  it("C4: a watch that throws on start rethrows and leaves nothing running", () => {
    const h = makeHarness();
    const before = h.db.liveWatcherCount;
    h.db.failWatch = new Error("no watch");
    expect(() => h.layer.shifts.watchCurrent(() => undefined)).toThrow(
      "no watch",
    );
    h.db.failWatch = null;
    expect(h.db.liveWatcherCount).toBe(before);
  });

  it("C5: the watch is not filtered by owner and does not call the owner guard", async () => {
    const h = makeHarness({ userId: USER_B });
    h.db.applyServerRows("local_meta", [
      { id: "owner_user_id", value: USER_A },
    ]);
    put(h.db, id(1));
    const w = watch(h);
    await settle();
    expect(w.last()?.id).toBe(id(1));
    w.stop();
  });
});

describe("shifts.open refusals", () => {
  const ALREADY_OPEN = [
    { path: ["shift"], message: "a shift is already open" },
  ];

  it("D1: refuses while an open row exists (made here, queued; or synced), writes nothing", async () => {
    const queued = await ownedHarness();
    await queued.layer.shifts.open({ openingFloat: 1 });
    let snap = queued.db.snapshot();
    expect(
      (await refusal(queued.layer.shifts.open({ openingFloat: 2 }))).issues,
    ).toEqual(ALREADY_OPEN);
    expect(queued.db.snapshot()).toEqual(snap);

    const synced = await ownedHarness();
    put(synced.db, id(1));
    snap = synced.db.snapshot();
    expect(
      (await refusal(synced.layer.shifts.open({ openingFloat: 2 }))).issues,
    ).toEqual(ALREADY_OPEN);
    expect(synced.db.snapshot()).toEqual(snap);
    expect(synced.db.rows("ps_crud")).toEqual([]);
  });

  it("D2: not refused when only closed rows exist, including one whose PATCH is queued", async () => {
    const h = await ownedHarness();
    put(h.db, id(1), { closed_at: T, counted_cash: 5 });
    await expect(
      h.layer.shifts.open({ id: id(2), openingFloat: 1 }),
    ).resolves.toBe(id(2));
    await h.layer.shifts.close({ shiftId: id(2), countedCash: 1 });
    await expect(
      h.layer.shifts.open({ id: id(3), openingFloat: 1 }),
    ).resolves.toBe(id(3));
  });

  it("D3: open, close, open leaves PUT 1, PATCH 1, PUT 2 in the queue, in order", async () => {
    const h = makeHarness();
    await h.layer.shifts.open({ id: id(1), openingFloat: 1 });
    await h.layer.shifts.close({ shiftId: id(1), countedCash: 2 });
    await h.layer.shifts.open({ id: id(2), openingFloat: 3 });
    expect(
      h.db.rows("ps_crud").map((r) => `${r.op} ${r.tbl} ${r.row_id}`),
    ).toEqual([
      `PUT shifts ${id(1)}`,
      `PATCH shifts ${id(1)}`,
      `PUT shifts ${id(2)}`,
    ]);
  });

  it("D4: an existing id (open or closed) is 'shift already exists' at path id, nothing written", async () => {
    const h = await ownedHarness();
    put(h.db, id(1), { closed_at: T, counted_cash: 5 });
    put(h.db, id(2));
    for (const sid of [id(1), id(2)]) {
      const snap = h.db.snapshot();
      const e = await refusal(
        h.layer.shifts.open({ id: sid, openingFloat: 1 }),
      );
      expect(e.issues).toEqual([
        { path: ["id"], message: "shift already exists" },
      ]);
      expect(h.db.snapshot()).toEqual(snap);
    }
  });

  it("D5: order of checks: validation, then DifferentUserError, then id exists, then already open", async () => {
    const other = makeHarness({ userId: USER_B });
    other.db.applyServerRows("local_meta", [
      { id: "owner_user_id", value: USER_A },
    ]);
    put(other.db, id(1)); // a shift is open too
    expect(
      (await refusal(other.layer.shifts.open({ openingFloat: -1 }))).issues[0]!
        .path,
    ).toEqual(["openingFloat"]);
    expect(
      (await refusal(other.layer.shifts.open({ id: "nope", openingFloat: 1 })))
        .issues[0]!.path,
    ).toEqual(["id"]);
    const snap = other.db.snapshot();
    await expect(
      other.layer.shifts.open({ openingFloat: 1 }),
    ).rejects.toBeInstanceOf(DifferentUserError);
    expect(other.db.snapshot()).toEqual(snap);

    const h = await ownedHarness();
    put(h.db, id(1)); // open, and the id exists: the id message wins
    const e = await refusal(
      h.layer.shifts.open({ id: id(1), openingFloat: 1 }),
    );
    expect(e.issues).toEqual([
      { path: ["id"], message: "shift already exists" },
    ]);
  });

  it.each([-1, 1.5, NaN, Infinity, 9007199254740992])(
    "D6: float %p is refused at openingFloat with no write",
    async (openingFloat) => {
      const h = await ownedHarness();
      const snap = h.db.snapshot();
      const e = await refusal(h.layer.shifts.open({ openingFloat }));
      expect(new Set(e.issues.map((i) => i.path.join(".")))).toEqual(
        new Set(["openingFloat"]),
      );
      expect(h.db.snapshot()).toEqual(snap);
    },
  );

  it.each([0, 1, 9007199254740991])(
    "D7: float %p is stored as that exact integer",
    async (openingFloat) => {
      const h = makeHarness();
      const sid = await h.layer.shifts.open({ openingFloat });
      expect((await h.layer.shifts.get(sid))!.openingFloat).toBe(openingFloat);
      expect(h.db.rows("shifts")[0]!.opening_float).toBe(openingFloat);
    },
  );

  it("D8: a non-UUID id is refused at id; id and opened_at default", async () => {
    const h = makeHarness();
    const e = await refusal(
      h.layer.shifts.open({ id: "nope", openingFloat: 1 }),
    );
    expect(e.issues.map((i) => i.path)).toEqual([["id"]]);
    expect(h.db.rows("shifts")).toEqual([]);
    const sid = await h.layer.shifts.open({ openingFloat: 1 });
    expect(h.db.rows("shifts")[0]).toMatchObject({
      id: sid,
      opened_at: T,
      created_at: T,
    });
  });
});

describe("concurrency", () => {
  it("E1: two opens together: one resolves, the other is 'a shift is already open'", async () => {
    const h = await ownedHarness();
    const r = await Promise.allSettled([
      h.layer.shifts.open({ openingFloat: 1 }),
      h.layer.shifts.open({ openingFloat: 2 }),
    ]);
    expect(r.map((x) => x.status)).toEqual(["fulfilled", "rejected"]);
    expect(
      ((r[1] as PromiseRejectedResult).reason as ValidationError).issues,
    ).toEqual(ALREADY);
    expect(h.db.rows("shifts")).toHaveLength(1);
    expect(h.db.rows("ps_crud").map((q) => q.op)).toEqual(["PUT"]);
  });

  it("E2: three opens together: one resolves, two reject", async () => {
    const h = await ownedHarness();
    const r = await Promise.allSettled(
      [1, 2, 3].map((n) => h.layer.shifts.open({ openingFloat: n })),
    );
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    const rejected = r.filter(
      (x): x is PromiseRejectedResult => x.status === "rejected",
    );
    expect(rejected).toHaveLength(2);
    for (const x of rejected)
      expect((x.reason as ValidationError).issues).toEqual(ALREADY);
    expect(h.db.rows("shifts")).toHaveLength(1);
    expect(h.db.rows("ps_crud")).toHaveLength(1);
  });

  it("E3: two opens with the same id: the other rejects with 'shift already exists'", async () => {
    const h = await ownedHarness();
    const r = await Promise.allSettled([
      h.layer.shifts.open({ id: id(1), openingFloat: 1 }),
      h.layer.shifts.open({ id: id(1), openingFloat: 1 }),
    ]);
    expect(r.map((x) => x.status)).toEqual(["fulfilled", "rejected"]);
    expect(
      ((r[1] as PromiseRejectedResult).reason as ValidationError).issues,
    ).toEqual([{ path: ["id"], message: "shift already exists" }]);
    expect(h.db.rows("shifts")).toHaveLength(1);
  });

  it("E4: two closes together: one resolves, the other is 'shift is already closed'; exactly one PATCH", async () => {
    const h = await ownedHarness();
    const sid = await h.layer.shifts.open({ openingFloat: 1 });
    const r = await Promise.allSettled([
      h.layer.shifts.close({ shiftId: sid, countedCash: 10 }),
      h.layer.shifts.close({ shiftId: sid, countedCash: 20 }),
    ]);
    expect(r.map((x) => x.status)).toEqual(["fulfilled", "rejected"]);
    expect(
      ((r[1] as PromiseRejectedResult).reason as ValidationError).issues,
    ).toEqual([{ path: ["shiftId"], message: "shift is already closed" }]);
    expect(h.db.rows("ps_crud").filter((q) => q.op === "PATCH")).toHaveLength(
      1,
    );
    expect((await h.layer.shifts.get(sid))!.countedCash).toBe(10);
  });
});

describe("upload mapping is unchanged", () => {
  it("F1: open, close, open uploads POST shifts, POST rpc/close_shift, POST shifts", async () => {
    const h = makeHarness();
    await h.layer.shifts.open({ id: id(1), openingFloat: 5000 });
    await h.layer.shifts.close({ shiftId: id(1), countedCash: 100 });
    await h.layer.shifts.open({ id: id(2), openingFloat: 0 });
    await h.layer.connector.uploadData(h.db);
    expect(h.server.labels()).toEqual([
      "POST shifts",
      "POST rpc/close_shift",
      "POST shifts",
    ]);
    expect(h.server.requests.every((r) => r.query.size === 0)).toBe(true);
  });
});

const ALREADY = [{ path: ["shift"], message: "a shift is already open" }];
