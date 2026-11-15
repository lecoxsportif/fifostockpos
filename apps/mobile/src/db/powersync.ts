import { PowerSyncDatabase } from "@powersync/react-native";
import { readConfig, type DbConfig } from "./config";
import { createDataLayer, type DataLayer } from "./data-layer";
import { createPhotoFiles } from "./photos/files";
import { schema } from "./schema";
import type {
  AuthSession,
  Connector,
  LocalDatabase,
  Row,
  SyncStatusInfo,
  UploadEntry,
} from "./types";

const DB_FILENAME = "fifostockpos.db";

/**
 * `getCrudBatch` returns the oldest `limit` queue entries (SDK default 100, no offset);
 * a smaller limit would report entry 101 onward as not queued.
 */
export const QUEUE_READ_LIMIT = 100000;

/** The SDK getters `statusOf` reads (a plain object with these is enough in tests). */
export interface SdkStatusLike {
  connected: boolean;
  connecting: boolean;
  uploading: boolean;
  downloading: boolean;
  uploadError?: Error;
  downloadError?: Error;
  lastSyncedAt?: Date;
}

/**
 * Reads the non-deprecated getters (not `dataFlowStatus`). No `Error` object or message
 * is exposed. An undefined or invalid `lastSyncedAt` becomes null.
 */
export function statusOf(s: SdkStatusLike): SyncStatusInfo {
  const at = s.lastSyncedAt;
  return {
    connected: s.connected,
    connecting: s.connecting,
    uploading: s.uploading,
    downloading: s.downloading,
    hasUploadError: s.uploadError !== undefined,
    hasDownloadError: s.downloadError !== undefined,
    lastSyncedAt: at instanceof Date && !Number.isNaN(at.getTime()) ? at : null,
  };
}

/** Wraps the SDK database in the thin `LocalDatabase` interface (callback APIs only). */
export function toLocalDatabase(db: PowerSyncDatabase): LocalDatabase {
  const local: LocalDatabase = {
    async execute(sql, params) {
      await db.execute(sql, params);
    },
    getAll: <T extends Row = Row>(sql: string, params?: unknown[]) =>
      db.getAll<T>(sql, params),
    writeTransaction: (cb) =>
      db.writeTransaction(async (tx) =>
        cb({
          async execute(sql, params) {
            await tx.execute(sql, params);
          },
          getAll: <T extends Row = Row>(sql: string, params?: unknown[]) =>
            tx.getAll<T>(sql, params),
        }),
      ),
    watch(sql, params, handler, options) {
      db.watch(
        sql,
        params,
        {
          onResult: (result) => handler.onResult(result.rows?._array ?? []),
          onError: handler.onError,
        },
        { signal: options?.signal },
      );
    },
    async getNextCrudTransaction() {
      const tx = await db.getNextCrudTransaction();
      if (tx === null) return null;
      const crud: UploadEntry[] = tx.crud.map((entry) => ({
        id: entry.id,
        // UpdateType is a string enum ("PUT" | "PATCH" | "DELETE").
        op: String(entry.op) as UploadEntry["op"],
        table: entry.table,
        opData: entry.opData,
      }));
      return { crud, complete: () => tx.complete() };
    },
    async getUploadQueueStats() {
      const stats = await db.getUploadQueueStats();
      return { count: stats.count };
    },
    watchPendingCount(cb, options) {
      const push = () => {
        db.getUploadQueueStats().then(
          (stats) => cb(stats.count),
          () => undefined,
        );
      };
      push();
      db.onChange(
        { onChange: push },
        { tables: ["ps_crud"], signal: options?.signal },
      );
    },
    async getQueuedIds(table) {
      const batch = await db.getCrudBatch(QUEUE_READ_LIMIT);
      if (batch === null) return [];
      const ids = new Set<string>();
      for (const entry of batch.crud) {
        // UpdateType is a string enum ("PUT" | "PATCH" | "DELETE").
        if (entry.table === table && String(entry.op) === "PUT") {
          ids.add(entry.id);
        }
      }
      return [...ids];
    },
    async getQueueEntries() {
      const batch = await db.getCrudBatch(QUEUE_READ_LIMIT);
      if (batch === null) return [];
      return batch.crud.map((entry) => ({
        table: entry.table,
        id: entry.id,
        // UpdateType is a string enum ("PUT" | "PATCH" | "DELETE").
        op: String(entry.op) as UploadEntry["op"],
      }));
    },
    watchQueuedIds(table, cb, options) {
      const signal = options?.signal;
      const push = () => {
        local.getQueuedIds(table).then(
          (ids) => {
            if (signal?.aborted !== true) cb(ids);
          },
          () => undefined,
        );
      };
      push();
      db.onChange({ onChange: push }, { tables: ["ps_crud"], signal });
    },
    status: () => statusOf(db.currentStatus),
    onStatusChange(cb) {
      return db.registerListener({
        statusChanged: () => cb(statusOf(db.currentStatus)),
      });
    },
    async connect(connector: Connector) {
      await db.connect({
        fetchCredentials: () => connector.fetchCredentials(),
        uploadData: () => connector.uploadData(local),
      });
    },
    disconnectAndClear: () => db.disconnectAndClear(),
  };
  return local;
}

/**
 * Creates the real PowerSync database (op-sqlite, the SDK default on React Native) and
 * the data layer over it. Not covered by Jest (native SQLite); checked by `typecheck`
 * and on a device in #130. Call `dataLayer.connect()` after sign-in.
 */
export function createPowerSyncDataLayer(
  session: AuthSession,
  config: DbConfig = readConfig(),
): DataLayer {
  const db = new PowerSyncDatabase({
    schema,
    database: { dbFilename: DB_FILENAME },
  });
  return createDataLayer({
    db: toLocalDatabase(db),
    session,
    // React Native's BodyInit type omits typed arrays, but its fetch accepts them; the
    // Storage upload sends a Uint8Array (device check, #141).
    fetch: (url, init) => fetch(url, { ...init, body: init.body as BodyInit }),
    photoFiles: createPhotoFiles(),
    ...config,
  });
}
