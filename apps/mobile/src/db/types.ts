/**
 * The thin seam between the data layer and the SDK. Everything outside `schema.ts`
 * and `powersync.ts` depends on these interfaces only, so Jest runs with a fake.
 */
export type Row = Record<string, unknown>;

export interface LocalTransaction {
  execute(sql: string, params?: unknown[]): Promise<void>;
  getAll<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface UploadEntry {
  /** The id of the record. */
  id: string;
  op: "PUT" | "PATCH" | "DELETE";
  table: string;
  opData?: Record<string, unknown>;
}

/** All queued writes made in one local write transaction, oldest first. */
export interface UploadTransaction {
  crud: UploadEntry[];
  complete(): Promise<void>;
}

export interface SyncStatusInfo {
  connected: boolean;
  connecting: boolean;
  uploading: boolean;
  downloading: boolean;
  /** True when the SDK holds an upload error. The error itself is never exposed. */
  hasUploadError: boolean;
  /** True when the SDK holds a download error. The error itself is never exposed. */
  hasDownloadError: boolean;
  lastSyncedAt: Date | null;
}

/** The status of a database that is not connected and has never synced. */
export const DISCONNECTED_STATUS: SyncStatusInfo = {
  connected: false,
  connecting: false,
  uploading: false,
  downloading: false,
  hasUploadError: false,
  hasDownloadError: false,
  lastSyncedAt: null,
};

export interface Connector {
  fetchCredentials(): Promise<{ endpoint: string; token: string } | null>;
  uploadData(db: LocalDatabase): Promise<void>;
}

export interface WatchOptions {
  signal?: AbortSignal;
}

export interface LocalDatabase {
  execute(sql: string, params?: unknown[]): Promise<void>;
  getAll<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T[]>;
  writeTransaction<T>(cb: (tx: LocalTransaction) => Promise<T>): Promise<T>;
  /** Callback form only (no async iterators); calls back now and after each change. */
  watch(
    sql: string,
    params: unknown[],
    handler: { onResult: (rows: Row[]) => void; onError?: (e: Error) => void },
    options?: WatchOptions,
  ): void;
  getNextCrudTransaction(): Promise<UploadTransaction | null>;
  getUploadQueueStats(): Promise<{ count: number }>;
  /** Calls back with the queued row count now and whenever the queue changes. */
  watchPendingCount(cb: (count: number) => void, options?: WatchOptions): void;
  /**
   * The unique record ids of the queued `PUT` entries of `table`, oldest first (`[]`
   * when none). Never read `ps_crud` with SQL: its columns differ per implementation.
   */
  getQueuedIds(table: string): Promise<string[]>;
  /**
   * Calls back (asynchronously) now and after every change to the upload queue with
   * `getQueuedIds(table)`. A rejected read is swallowed (the last value stays); nothing
   * is called back after `options.signal` aborts.
   */
  watchQueuedIds(
    table: string,
    cb: (ids: string[]) => void,
    options?: WatchOptions,
  ): void;
  /**
   * Every entry of the upload queue, oldest first (`[]` when empty). Never read
   * `ps_crud` with SQL: its columns differ per implementation.
   */
  getQueueEntries(): Promise<
    { table: string; id: string; op: "PUT" | "PATCH" | "DELETE" }[]
  >;
  status(): SyncStatusInfo;
  /** Returns the function that removes the listener. */
  onStatusChange(cb: (status: SyncStatusInfo) => void): () => void;
  connect(connector: Connector): Promise<void>;
  disconnectAndClear(): Promise<void>;
}

/** Supplied by #24 (real) or a test (fake). */
export interface AuthSession {
  userId: string;
  getAccessToken(): Promise<string>;
  refresh(): Promise<void>;
}

export interface HttpResponse {
  status: number;
  text(): Promise<string>;
}
export type FetchLike = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: string | Uint8Array;
    signal?: AbortSignal;
  },
) => Promise<HttpResponse>;

/**
 * The file access of the photo upload queue. The real one (`photos/files.ts`) wraps
 * `expo-file-system`; Jest passes an in-memory fake.
 */
export interface PhotoFiles {
  /** False when the file is gone or the check fails. */
  exists(uri: string): boolean;
  read(uri: string): Promise<Uint8Array>;
  /** Size in bytes (0 when unknown). */
  size(uri: string): number;
  /** Never throws. */
  delete(uri: string): void;
}

export type NewId = () => string | Promise<string>;
