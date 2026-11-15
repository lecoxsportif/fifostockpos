/**
 * An in-memory stand-in for the PowerSync database, for Jest only (never imported by
 * app code). It runs real SQL on Node's built-in SQLite and reproduces what the SDK does
 * for the upload queue: every write to a synced table is recorded in order (INSERT as
 * PUT with all columns, UPDATE as PATCH with the changed columns, DELETE as DELETE),
 * grouped by write transaction. Columns have no type affinity so a synced text number
 * such as "56000" stays text, like the service's JSON strings.
 */
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { SCHEMA_DEF } from "../schema-def";
import { DISCONNECTED_STATUS } from "../types";
import type {
  Connector,
  LocalDatabase,
  LocalTransaction,
  Row,
  SyncStatusInfo,
  UploadEntry,
  UploadTransaction,
  WatchOptions,
} from "../types";

type Params = unknown[] | undefined;

interface Watcher {
  sql: string;
  params: unknown[];
  onResult: (rows: Row[]) => void;
  onError?: (e: Error) => void;
  signal?: AbortSignal;
}

interface QueueWatcher {
  table: string;
  cb: (ids: string[]) => void;
  signal?: AbortSignal;
}

export class FakeDatabase implements LocalDatabase {
  private readonly sqlite = new DatabaseSync(":memory:");
  private readonly watchers = new Set<Watcher>();
  private readonly pendingWatchers = new Set<(count: number) => void>();
  private readonly queueWatchers = new Set<QueueWatcher>();
  private readonly statusListeners = new Set<(s: SyncStatusInfo) => void>();
  private lock: Promise<unknown> = Promise.resolve();
  private txCounter = 0;
  private current: SyncStatusInfo = { ...DISCONNECTED_STATUS };

  connector: Connector | null = null;
  /** Number of `connect` calls. */
  connectCalls = 0;
  /** Called by `connect` after it stores the connector (script a sync here). */
  onConnect?: (connector: Connector) => void | Promise<void>;
  disconnectAndClearCalls = 0;
  /** Set to make the next disconnectAndClear reject, like an SDK failure. */
  failClear: Error | null = null;
  /** Set to make the queue reads (getQueuedIds, watchQueuedIds, getQueueEntries) reject while set. */
  failReads: Error | null = null;
  /** Set to make `watch` throw on start while set. */
  failWatch: Error | null = null;

  constructor() {
    this.sqlite.function("uuid", () => randomUUID());
    this.sqlite.exec(`
      CREATE TABLE ps_ctx (suppress INTEGER NOT NULL, tx_id INTEGER);
      INSERT INTO ps_ctx VALUES (0, NULL);
      CREATE TABLE ps_crud (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        tx_id INTEGER, op TEXT, tbl TEXT, row_id TEXT, data TEXT
      );
    `);
    for (const [name, def] of Object.entries(SCHEMA_DEF)) {
      const columns = Object.keys(def.columns);
      this.sqlite.exec(
        `CREATE TABLE ${name} (id TEXT PRIMARY KEY, ${columns.join(", ")})`,
      );
      if ("localOnly" in def && def.localOnly) continue;
      const when = "WHEN (SELECT suppress FROM ps_ctx) = 0";
      const ctx = "(SELECT tx_id FROM ps_ctx)";
      const obj = columns.map((c) => `'${c}', NEW.${c}`).join(", ");
      const changed = columns
        .map(
          (c) =>
            `SELECT '${c}' AS k, NEW.${c} AS v WHERE NEW.${c} IS NOT OLD.${c}`,
        )
        .join(" UNION ALL ");
      this.sqlite.exec(`
        CREATE TRIGGER ${name}_ins AFTER INSERT ON ${name} ${when} BEGIN
          INSERT INTO ps_crud (tx_id, op, tbl, row_id, data)
          VALUES (${ctx}, 'PUT', '${name}', NEW.id, json_object(${obj}));
        END;
        CREATE TRIGGER ${name}_upd AFTER UPDATE ON ${name} ${when} BEGIN
          INSERT INTO ps_crud (tx_id, op, tbl, row_id, data)
          VALUES (${ctx}, 'PATCH', '${name}', NEW.id,
            (SELECT json_group_object(k, v) FROM (${changed})));
        END;
        CREATE TRIGGER ${name}_del AFTER DELETE ON ${name} ${when} BEGIN
          INSERT INTO ps_crud (tx_id, op, tbl, row_id, data)
          VALUES (${ctx}, 'DELETE', '${name}', OLD.id, NULL);
        END;
      `);
    }
  }

  // ---- SQL ------------------------------------------------------------------

  private all(sql: string, params: Params): Row[] {
    return this.sqlite.prepare(sql).all(...toSqlParams(params)) as Row[];
  }
  private run(sql: string, params: Params): void {
    this.sqlite.prepare(sql).run(...toSqlParams(params));
  }
  private serialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.lock.then(fn, fn);
    this.lock = next.catch(() => undefined);
    return next;
  }

  async execute(sql: string, params?: Params): Promise<void> {
    await this.serialized(async () => {
      this.run(sql, params);
    });
    this.notify();
  }
  async getAll<T extends Row = Row>(
    sql: string,
    params?: Params,
  ): Promise<T[]> {
    return this.all(sql, params) as T[];
  }

  async writeTransaction<T>(
    cb: (tx: LocalTransaction) => Promise<T>,
  ): Promise<T> {
    const result = await this.serialized(async () => {
      this.sqlite.exec("BEGIN");
      this.run("UPDATE ps_ctx SET tx_id = ?", [++this.txCounter]);
      try {
        const value = await cb({
          execute: async (sql, params) => this.run(sql, params),
          getAll: async <R extends Row = Row>(sql: string, params?: Params) =>
            this.all(sql, params) as R[],
        });
        this.run("UPDATE ps_ctx SET tx_id = NULL", []);
        this.sqlite.exec("COMMIT");
        return value;
      } catch (error) {
        this.sqlite.exec("ROLLBACK");
        throw error;
      }
    });
    this.notify();
    return result;
  }

  // ---- watching -------------------------------------------------------------

  watch(
    sql: string,
    params: unknown[],
    handler: { onResult: (rows: Row[]) => void; onError?: (e: Error) => void },
    options?: WatchOptions,
  ): void {
    if (this.failWatch !== null) throw this.failWatch;
    const watcher: Watcher = {
      sql,
      params,
      onResult: handler.onResult,
      onError: handler.onError,
      signal: options?.signal,
    };
    this.watchers.add(watcher);
    queueMicrotask(() => this.deliver(watcher));
  }

  /** Calls the `onError` of every live (not aborted) watcher, like a failed re-query. */
  emitWatchError(error: Error): void {
    for (const w of [...this.watchers]) {
      if (!w.signal?.aborted) w.onError?.(error);
    }
  }

  /** Number of live `watch` subscriptions (aborted ones do not count). */
  get liveWatcherCount(): number {
    let n = 0;
    for (const w of this.watchers) if (!w.signal?.aborted) n++;
    return n;
  }

  watchPendingCount(cb: (count: number) => void, options?: WatchOptions): void {
    options?.signal?.addEventListener("abort", () =>
      this.pendingWatchers.delete(cb),
    );
    this.pendingWatchers.add(cb);
    queueMicrotask(() => cb(this.queueCount()));
  }

  watchQueuedIds(
    table: string,
    cb: (ids: string[]) => void,
    options?: WatchOptions,
  ): void {
    const watcher: QueueWatcher = { table, cb, signal: options?.signal };
    options?.signal?.addEventListener("abort", () =>
      this.queueWatchers.delete(watcher),
    );
    this.queueWatchers.add(watcher);
    queueMicrotask(() => this.deliverQueue(watcher));
  }

  private deliverQueue(w: QueueWatcher): void {
    if (w.signal?.aborted) {
      this.queueWatchers.delete(w);
      return;
    }
    if (this.failReads !== null) return; // a rejected read is swallowed
    w.cb(this.queuedIds(w.table));
  }

  private queuedIds(table: string): string[] {
    return this.all(
      `SELECT row_id FROM ps_crud WHERE tbl = ? AND op = 'PUT' GROUP BY row_id ORDER BY min(seq)`,
      [table],
    ).map((r) => String(r.row_id));
  }

  async getQueuedIds(table: string): Promise<string[]> {
    if (this.failReads !== null) throw this.failReads;
    return this.queuedIds(table);
  }

  async getQueueEntries(): Promise<
    { table: string; id: string; op: "PUT" | "PATCH" | "DELETE" }[]
  > {
    if (this.failReads !== null) throw this.failReads;
    return this.all("SELECT tbl, row_id, op FROM ps_crud ORDER BY seq", []).map(
      (r) => ({
        table: String(r.tbl),
        id: String(r.row_id),
        op: r.op as "PUT" | "PATCH" | "DELETE",
      }),
    );
  }

  private deliver(w: Watcher): void {
    if (w.signal?.aborted) {
      this.watchers.delete(w);
      return;
    }
    w.onResult(this.all(w.sql, w.params));
  }

  private notify(): void {
    for (const w of [...this.watchers]) this.deliver(w);
    const count = this.queueCount();
    for (const cb of [...this.pendingWatchers]) cb(count);
    for (const w of [...this.queueWatchers]) this.deliverQueue(w);
  }

  private queueCount(): number {
    return Number(
      (this.all("SELECT count(*) AS c FROM ps_crud", [])[0] as Row).c,
    );
  }

  // ---- upload queue ---------------------------------------------------------

  async getUploadQueueStats(): Promise<{ count: number }> {
    return { count: this.queueCount() };
  }

  async getNextCrudTransaction(): Promise<UploadTransaction | null> {
    const first = this.all("SELECT * FROM ps_crud ORDER BY seq LIMIT 1", [])[0];
    if (first === undefined) return null;
    const rows =
      first.tx_id === null
        ? [first]
        : this.all("SELECT * FROM ps_crud WHERE tx_id = ? ORDER BY seq", [
            first.tx_id,
          ]);
    const crud: UploadEntry[] = rows.map((r) => ({
      id: String(r.row_id),
      op: r.op as UploadEntry["op"],
      table: String(r.tbl),
      opData:
        r.data === null
          ? undefined
          : (JSON.parse(String(r.data)) as Record<string, unknown>),
    }));
    return {
      crud,
      complete: async () => {
        for (const r of rows)
          this.run("DELETE FROM ps_crud WHERE seq = ?", [r.seq]);
        this.notify();
      },
    };
  }

  // ---- status, connection ---------------------------------------------------

  status(): SyncStatusInfo {
    return this.current;
  }
  onStatusChange(cb: (s: SyncStatusInfo) => void): () => void {
    this.statusListeners.add(cb);
    return () => this.statusListeners.delete(cb);
  }
  /** Number of registered status listeners. */
  statusListenerCount(): number {
    return this.statusListeners.size;
  }
  /** Merges `status` over the current status and notifies the listeners. */
  setStatus(status: Partial<SyncStatusInfo>): void {
    this.current = { ...this.current, ...status };
    for (const cb of [...this.statusListeners]) cb(this.current);
  }

  async connect(connector: Connector): Promise<void> {
    this.connectCalls++;
    this.connector = connector;
    await this.onConnect?.(connector);
  }

  async disconnectAndClear(): Promise<void> {
    this.disconnectAndClearCalls++;
    if (this.failClear !== null) throw this.failClear;
    this.connector = null;
    for (const [name] of Object.entries(SCHEMA_DEF))
      this.run(`DELETE FROM ${name}`, []);
    this.run("DELETE FROM ps_crud", []);
    this.notify();
    this.setStatus({ ...DISCONNECTED_STATUS });
  }

  // ---- test helpers ---------------------------------------------------------

  /** Rows as the sync service delivers them: no queue entry, values may be text. */
  applyServerRows(table: string, rows: Row[]): void {
    this.run("UPDATE ps_ctx SET suppress = 1", []);
    try {
      for (const row of rows) {
        const cols = Object.keys(row);
        this.run(
          `INSERT OR REPLACE INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`,
          cols.map((c) => row[c]),
        );
      }
    } finally {
      this.run("UPDATE ps_ctx SET suppress = 0", []);
    }
    this.notify();
  }

  /** Rows removed as the sync service removes them: no queue entry. */
  removeServerRows(table: string, ids: string[]): void {
    this.run("UPDATE ps_ctx SET suppress = 1", []);
    try {
      for (const id of ids) this.run(`DELETE FROM ${table} WHERE id = ?`, [id]);
    } finally {
      this.run("UPDATE ps_ctx SET suppress = 0", []);
    }
    this.notify();
  }

  rows(table: string): Row[] {
    return this.all(`SELECT * FROM ${table} ORDER BY rowid`, []);
  }

  /** Every table's rows, to prove a refused write changed nothing. */
  snapshot(): Record<string, Row[]> {
    const out: Record<string, Row[]> = {
      ps_crud: this.all("SELECT * FROM ps_crud", []),
    };
    for (const name of Object.keys(SCHEMA_DEF)) out[name] = this.rows(name);
    return out;
  }
}

function toSqlParams(params: Params): (string | number | null)[] {
  return (params ?? []).map((p) => {
    if (typeof p === "boolean") return p ? 1 : 0;
    if (p === undefined) return null;
    return p as string | number | null;
  });
}
