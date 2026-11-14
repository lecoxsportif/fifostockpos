import { randomUUID } from "node:crypto";
import { createDataLayer, type DataLayer } from "../data-layer";
import type { AuthSession } from "../types";
import { FakeDatabase } from "./fake-database";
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
  opts: { userId?: string; db?: FakeDatabase; server?: FakeServer } = {},
) {
  const db = opts.db ?? new FakeDatabase();
  const server = opts.server ?? new FakeServer();
  const session = new FakeSession(opts.userId ?? USER_A);
  const layer: DataLayer = createDataLayer({
    db,
    session,
    fetch: server.fetch,
    supabaseUrl: SUPABASE_URL,
    supabaseAnonKey: "anon-key",
    powersyncUrl: "http://powersync.test",
    newId: () => randomUUID(),
    now: () => "2026-11-14T10:00:00.000Z",
  });
  return { db, server, session, layer };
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
