import { DifferentUserError } from "./errors";
import type { LocalDatabase } from "./types";

const OWNER_KEY = "owner_user_id";

export async function readOwner(db: LocalDatabase): Promise<string | null> {
  const rows = await db.getAll<{ value: string | null }>(
    "SELECT value FROM local_meta WHERE id = ?",
    [OWNER_KEY],
  );
  return rows[0]?.value ?? null;
}

/**
 * Stores the owner when the database is first used and refuses another user.
 * The server overwrites the owner column with the token's user, so uploading
 * user A's queue with B's token would re-attribute A's sales to B.
 */
export async function ensureOwner(
  db: LocalDatabase,
  userId: string,
): Promise<void> {
  const owner = await readOwner(db);
  if (owner === null) {
    await db.execute("INSERT INTO local_meta (id, value) VALUES (?, ?)", [
      OWNER_KEY,
      userId,
    ]);
    return;
  }
  if (owner !== userId) throw new DifferentUserError();
}
