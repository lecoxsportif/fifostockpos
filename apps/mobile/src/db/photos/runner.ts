import { readOwner } from "../ownership";
import type {
  AuthSession,
  FetchLike,
  LocalDatabase,
  PhotoFiles,
  Row,
  SyncStatusInfo,
} from "../types";
import { classifyStorageAnswer } from "./classify";

export type PhotoUploadStatus = "pending" | "uploading" | "uploaded" | "failed";

export interface PhotoUploadRow {
  id: string;
  status: PhotoUploadStatus;
  attempts: number;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
}

export const MAX_PHOTO_BYTES = 5242880;
export const REQUEST_TIMEOUT_MS = 120_000;
/** Delays after consecutive transient failures; the last one repeats. */
export const RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000, 300_000];
export const PURGE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

export interface PhotoRunnerOptions {
  db: LocalDatabase;
  session: AuthSession;
  fetch: FetchLike;
  files: PhotoFiles;
  supabaseUrl: string;
  supabaseAnonKey: string;
  now: () => string;
}

export interface PhotoRunner {
  /** Recovers after a restart and runs a first pass. Does nothing if already running. */
  start(): Promise<void>;
  /** Clears the timer and the status listener and waits for a request in flight. */
  stop(): Promise<void>;
  /** Asks for a pass now (no-op when not running). */
  nudge(): void;
}

type Attempt = "uploaded" | "transient" | "failed" | "stale";

/**
 * Uploads `pending` rows of `photo_uploads` to the private `purchase-photos` bucket,
 * oldest first and one at a time. It is independent of the PowerSync queue. It never asks
 * whether the phone is online: it tries and classifies the answer. Passes start from
 * `start()`, a nudge, the database status going to connected and the retry timer.
 */
export function createPhotoRunner(options: PhotoRunnerOptions): PhotoRunner {
  const { db, session, files, now } = options;

  let started = false;
  let ready = false;
  /** Changes on every stop, so work that began before a stop can tell it is stale. */
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let unsubscribe: (() => void) | null = null;
  let passPromise: Promise<void> | null = null;
  let rerun = false;
  let failures = 0;

  const clearTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  async function mark(
    id: string,
    from: PhotoUploadStatus,
    to: PhotoUploadStatus,
    extra: { attempt?: boolean; code?: string; message?: string } = {},
  ): Promise<void> {
    await db.execute(
      `UPDATE photo_uploads
       SET status = ?, attempts = attempts + ?, error_code = ?, error_message = ?, updated_at = ?
       WHERE id = ? AND status = ?`,
      [
        to,
        extra.attempt ? 1 : 0,
        to === "failed" ? (extra.code ?? null) : null,
        to === "failed" ? (extra.message ?? null) : null,
        now(),
        id,
        from,
      ],
    );
  }

  /** One request with a 120 s abort. A throw means no usable answer. */
  async function post(
    storagePath: string,
    bytes: Uint8Array,
    token: string,
  ): Promise<{ status: number; text: string }> {
    const controller = new AbortController();
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => {
        controller.abort();
        reject(new Error("upload request timed out"));
      }, REQUEST_TIMEOUT_MS);
    });
    const request = (async () => {
      const response = await options.fetch(
        `${options.supabaseUrl}/storage/v1/object/purchase-photos/${storagePath}`,
        {
          method: "POST",
          headers: {
            apikey: options.supabaseAnonKey,
            Authorization: `Bearer ${token}`,
            "Content-Type": "image/jpeg",
          },
          body: bytes,
          signal: controller.signal,
        },
      );
      return { status: response.status, text: await response.text() };
    })();
    request.catch(() => undefined); // a late failure after the timeout is not unhandled
    try {
      return await Promise.race([request, timeout]);
    } finally {
      clearTimeout(timeoutId);
    }
  }

  async function uploadOne(row: Row, gen: number): Promise<Attempt> {
    const id = String(row.id);
    const localPath = String(row.local_path);
    const storagePath = String(row.storage_path);
    const stale = () => gen !== generation;
    const fail = async (code: string, message: string): Promise<Attempt> => {
      await mark(id, "pending", "failed", { code, message });
      return "failed";
    };

    // Checks before any request: file exists, size, then the request.
    if (!files.exists(localPath)) {
      return fail("file_missing", "The photo file is no longer on this phone");
    }
    const size = files.size(localPath);
    if (size === 0) return fail("file_empty", "The photo file is empty");
    if (size > MAX_PHOTO_BYTES) {
      return fail("file_too_large", `The photo is ${size} bytes (limit 5 MiB)`);
    }
    let bytes: Uint8Array;
    try {
      bytes = await files.read(localPath);
    } catch {
      if (!files.exists(localPath)) {
        return fail(
          "file_missing",
          "The photo file is no longer on this phone",
        );
      }
      return "transient";
    }
    if (stale()) return "stale";

    let refreshed = false;
    let from: PhotoUploadStatus = "pending";
    for (;;) {
      // Once per request actually sent (also when the token call fails).
      await mark(id, from, "uploading", { attempt: true });
      from = "uploading";
      let answer: { status: number; text: string };
      try {
        const token = await session.getAccessToken();
        answer = await post(storagePath, bytes, token);
      } catch {
        if (stale()) return "stale";
        await mark(id, "uploading", "pending");
        return "transient";
      }
      if (stale()) return "stale";

      const verdict = classifyStorageAnswer(answer.status, answer.text);
      if (verdict.type === "auth") {
        if (!refreshed) {
          refreshed = true;
          try {
            await session.refresh();
          } catch {
            if (stale()) return "stale";
            await mark(id, "uploading", "pending");
            return "transient";
          }
          if (stale()) return "stale";
          continue; // resend with the new token
        }
        // Never `failed` for an auth error.
        await mark(id, "uploading", "pending");
        return "transient";
      }
      if (verdict.type === "uploaded") {
        await mark(id, "uploading", "uploaded");
        files.delete(localPath);
        return "uploaded";
      }
      if (verdict.type === "permanent") {
        await mark(id, "uploading", "failed", {
          code: verdict.code,
          message: verdict.message,
        });
        return "failed";
      }
      await mark(id, "uploading", "pending");
      return "transient";
    }
  }

  /** Returns true when the pass ended on a transient failure. */
  async function runPass(gen: number): Promise<boolean> {
    for (;;) {
      if (gen !== generation) return false;
      if ((await readOwner(db)) !== session.userId) return false;
      const rows = await db.getAll(
        `SELECT * FROM photo_uploads WHERE status = 'pending'
         ORDER BY created_at, id LIMIT 1`,
      );
      if (gen !== generation) return false;
      const row = rows[0];
      if (row === undefined) return false;
      let result: Attempt;
      try {
        result = await uploadOne(row, gen);
      } catch {
        // Unexpected (a database or file error): put the row back and try later.
        if (gen !== generation) return false;
        try {
          await mark(String(row.id), "uploading", "pending");
        } catch {
          // the next start resets a row left in `uploading`
        }
        result = "transient";
      }
      if (result === "stale") return false;
      if (result === "uploaded") failures = 0;
      if (result === "transient") {
        const delay =
          RETRY_DELAYS_MS[Math.min(failures, RETRY_DELAYS_MS.length - 1)]!;
        failures++;
        clearTimer();
        timer = setTimeout(() => {
          timer = null;
          nudge();
        }, delay);
        return true;
      }
    }
  }

  function startPass(): void {
    const gen = generation;
    clearTimer();
    passPromise = runPass(gen)
      .catch(() => false)
      .then((transient) => {
        passPromise = null;
        if (rerun) {
          rerun = false;
          // After a transient failure the retry timer already decides when to go on.
          if (!transient && ready && gen === generation) startPass();
        }
      });
  }

  function nudge(): void {
    if (!ready) return;
    if (passPromise !== null) {
      rerun = true;
      return;
    }
    startPass();
  }

  async function recover(gen: number): Promise<void> {
    await db.execute(
      "UPDATE photo_uploads SET status = 'pending', updated_at = ? WHERE status = 'uploading'",
      [now()],
    );
    const uploaded = await db.getAll(
      "SELECT id, local_path, updated_at FROM photo_uploads WHERE status = 'uploaded'",
    );
    if (gen !== generation) return;
    for (const row of uploaded) {
      const path = String(row.local_path);
      if (files.exists(path)) files.delete(path);
    }
    // A queued submission still needs the `uploaded` row of its photo (the gate), so
    // nothing is purged while the queue holds an entry.
    if ((await db.getUploadQueueStats()).count !== 0) return;
    const cutoff = Date.parse(now()) - PURGE_AFTER_MS;
    for (const row of uploaded) {
      if (Date.parse(String(row.updated_at)) < cutoff) {
        if (gen !== generation) return;
        await db.execute(
          "DELETE FROM photo_uploads WHERE id = ? AND status = 'uploaded'",
          [row.id],
        );
      }
    }
  }

  return {
    async start() {
      if (started) return;
      started = true;
      const gen = generation;
      try {
        if ((await readOwner(db)) !== session.userId) {
          started = false;
          return;
        }
        await recover(gen);
      } catch (error) {
        if (gen === generation) started = false;
        throw error;
      }
      if (gen !== generation) return;
      let wasConnected = db.status().connected;
      unsubscribe = db.onStatusChange((status: SyncStatusInfo) => {
        const reconnected = !wasConnected && status.connected;
        wasConnected = status.connected;
        if (reconnected) nudge();
      });
      ready = true;
      nudge();
    },

    async stop() {
      if (!started) return;
      started = false;
      ready = false;
      generation++;
      rerun = false;
      failures = 0;
      clearTimer();
      unsubscribe?.();
      unsubscribe = null;
      const running = passPromise;
      if (running !== null) await running;
    },

    nudge,
  };
}
