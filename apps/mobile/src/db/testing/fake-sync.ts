import type { Connector } from "../types";
import type { FakeDatabase } from "./fake-database";

/**
 * Scripts what the SDK does on a reconnect, for `FakeDatabase.onConnect`: connecting,
 * connected, uploading around `connector.uploadData(db)` (a throw sets
 * `hasUploadError`), then a later `lastSyncedAt`.
 */
export function fakeSyncOnConnect(
  db: FakeDatabase,
  opts: { lastSyncedAt?: Date } = {},
): (connector: Connector) => Promise<void> {
  return async (connector) => {
    const previous = db.status().lastSyncedAt;
    db.setStatus({ connected: false, connecting: true });
    db.setStatus({ connected: true, connecting: false });
    db.setStatus({ uploading: true });
    try {
      await connector.uploadData(db);
      db.setStatus({
        uploading: false,
        hasUploadError: false,
        hasDownloadError: false,
      });
    } catch {
      db.setStatus({ hasUploadError: true, uploading: false });
    }
    db.setStatus({
      lastSyncedAt:
        opts.lastSyncedAt ??
        new Date(Math.max(Date.now(), (previous?.getTime() ?? 0) + 1000)),
    });
  };
}
