/** Shared helpers of the photo queue tests (#140). Jest only. */
import { randomUUID } from "node:crypto";
import type { FakeDatabase } from "./fake-database";
import { makeHarness, USER_A } from "./harness";
import type { LoggedRequest } from "./fake-server";

export type Harness = ReturnType<typeof makeHarness>;

/** Lets every pending promise settle (timers are left alone: it uses setImmediate). */
export const flush = () =>
  new Promise<void>((resolve) => setImmediate(resolve));

export async function until(
  condition: () => boolean | Promise<boolean>,
  tries = 200,
): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if (await condition()) return;
    await flush();
  }
  throw new Error("condition was not met");
}

export const PHOTO_TIME = "2026-11-14T09:00:00.000Z";
export const GPS = { latitude: 5.6037, longitude: -0.187 };
export const BYTES = new Uint8Array([255, 216, 255, 224, 1, 2, 3]);

/** A fixed UUID v4 so ordering by id is predictable. */
export const idN = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export const photoUri = (name: string | number) =>
  `file:///docs/purchase-photos/${name}.jpg`;

export interface Recorded {
  id: string;
  uri: string;
  storagePath: string;
}

/** Adds a photo file and records a Makola submission for it (quantity 3, total 1000). */
export async function recordMakola(
  h: Harness,
  over: { n?: number; id?: string; bytes?: Uint8Array | number } = {},
): Promise<Recorded> {
  const n = over.n ?? Math.floor(Math.random() * 1e9);
  const uri = h.files.add(photoUri(n), over.bytes ?? BYTES);
  const id = await h.layer.submissions.recordMakola({
    id: over.id,
    itemId: randomUUID(),
    quantity: 3,
    totalPaid: 1000,
    photo: { path: uri, capturedAt: PHOTO_TIME, gps: GPS },
  });
  return { id, uri, storagePath: `${USER_A}/${id}.jpg` };
}

export const isStorage = (r: LoggedRequest) => r.path.startsWith("storage/");

export const photoRow = (db: FakeDatabase, id: string) =>
  db.rows("photo_uploads").find((r) => r.id === id);

export const statusOf = (db: FakeDatabase, id: string) =>
  photoRow(db, id)?.status;

/** Waits until the runner left the row in `status`. */
export const untilStatus = (
  db: FakeDatabase,
  id: string,
  status: string,
): Promise<void> => until(() => statusOf(db, id) === status);

/** An HTTP 400 answer of Storage with the real code in the body. */
export const storageError = (statusCode: string | number, message: string) => ({
  status: 400,
  body: { statusCode, error: "Error", message },
});

export const urlPath = (r: LoggedRequest) => {
  const u = new URL(r.url);
  return `${r.method} ${u.pathname}${u.search}`;
};
