import { randomUUID } from "node:crypto";
import { createDataLayer, type DataLayer } from "../data-layer";
import type { AuthSession } from "../types";
import { FakeDatabase } from "./fake-database";
import { FakePhotoFiles } from "./fake-files";
import { FakeServer } from "./fake-server";

export const USER_A = "11111111-1111-4111-8111-111111111111";
export const USER_B = "22222222-2222-4222-8222-222222222222";
export const SUPABASE_URL = "http://supabase.test";

export class FakeSession implements AuthSession {
  token = "token-1";
  refreshCalls = 0;
  /** Token the session holds after a refresh. */
  tokenAfterRefresh = "token-1";
  constructor(public userId: string = USER_A) {}
  async getAccessToken() {
    return this.token;
  }
  async refresh() {
    this.refreshCalls++;
    this.token = this.tokenAfterRefresh;
  }
}

export const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function makeHarness(
  opts: {
    userId?: string;
    db?: FakeDatabase;
    server?: FakeServer;
    files?: FakePhotoFiles;
    now?: () => string;
  } = {},
) {
  const db = opts.db ?? new FakeDatabase();
  const server = opts.server ?? new FakeServer();
  const files = opts.files ?? new FakePhotoFiles();
  const session = new FakeSession(opts.userId ?? USER_A);
  const layer: DataLayer = createDataLayer({
    db,
    session,
    fetch: server.fetch,
    supabaseUrl: SUPABASE_URL,
    supabaseAnonKey: "anon-key",
    powersyncUrl: "http://powersync.test",
    newId: () => randomUUID(),
    now: opts.now ?? (() => "2026-11-14T10:00:00.000Z"),
    photoFiles: files,
  });
  return { db, server, session, layer, files };
}

export const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A synced Cashier catalogue: two items, prices as the service sends them (text). */
export function seedItems(db: FakeDatabase) {
  const milk = randomUUID();
  const rice = randomUUID();
  db.applyServerRows("items", [
    { id: milk, name: "Milk tin", barcode: "111", unit: "400g tin", active: 1 },
    { id: rice, name: "Rice", barcode: "222", unit: "1kg bag", active: 1 },
  ]);
  return { milk, rice };
}

/** A `photo_uploads` row as the runner leaves it (for tests that need the gate to pass). */
export function seedPhotoUpload(
  db: FakeDatabase,
  row: {
    id: string;
    storagePath: string;
    status?: "pending" | "uploading" | "uploaded" | "failed";
    localPath?: string;
    errorCode?: string | null;
    errorMessage?: string | null;
    createdAt?: string;
    updatedAt?: string;
    attempts?: number;
  },
) {
  const at = "2026-11-14T10:00:00.000Z";
  db.applyServerRows("photo_uploads", [
    {
      id: row.id,
      local_path: row.localPath ?? `file:///docs/purchase-photos/${row.id}.jpg`,
      storage_path: row.storagePath,
      status: row.status ?? "uploaded",
      attempts: row.attempts ?? 1,
      error_code: row.errorCode ?? null,
      error_message: row.errorMessage ?? null,
      created_at: row.createdAt ?? at,
      updated_at: row.updatedAt ?? at,
    },
  ]);
}
