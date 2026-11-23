import { isUuid, read, rpc, signUrl } from "../data/server";
import { badInput, badResponse } from "../data/types";
import { PHOTO_URL_TTL_S } from "../constants";
import { MAX_PESEWAS } from "../money/ghs";
import {
  flagsPath,
  parseFlags,
  parseQueue,
  QUEUE_HEADERS,
  QUEUE_PATH,
  type Queue,
} from "./queue";

/** The pending queue and the open `photo_suspect` flag of each row; both reads must work. */
export async function loadQueue(token: string): Promise<Queue> {
  const { rows, total } = parseQueue(
    await read(token, QUEUE_PATH, QUEUE_HEADERS),
  );
  if (rows.length === 0) return { rows, total };
  const flags = parseFlags(
    (await read(token, flagsPath(rows.map((r) => r.id)))).text,
  );
  return {
    rows: rows.map((r) => ({ ...r, flag: flags.get(r.id) ?? null })),
    total,
  };
}

/** `approve_submission` or `reject_submission` with the body of the phone's request. */
export async function act(
  token: string,
  body: Record<string, unknown> | null,
): Promise<{ done: true }> {
  if (body === null || !isUuid(body.id)) throw badInput();
  if (body.kind === "approve") {
    const price = body.sellingPrice;
    if (
      typeof price !== "number" ||
      !Number.isSafeInteger(price) ||
      price < 1 ||
      price > MAX_PESEWAS
    )
      throw badInput();
    await rpc(token, "approve_submission", {
      submission_id: body.id,
      selling_price: price,
    });
    return { done: true };
  }
  if (body.kind === "reject") {
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (reason === "") throw badInput();
    await rpc(token, "reject_submission", {
      submission_id: body.id,
      reason,
    });
    return { done: true };
  }
  throw badInput();
}

const PHOTO_PATH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;

/** A signed URL for an object of the private bucket `purchase-photos`. */
export async function signPhoto(
  token: string,
  body: Record<string, unknown> | null,
): Promise<{ url: string }> {
  const path = body?.path;
  if (
    typeof path !== "string" ||
    !PHOTO_PATH.test(path) ||
    path.split("/").some((s) => s === "" || s === "." || s === "..")
  )
    throw badInput();
  const url = await signUrl(token, "purchase-photos", path, PHOTO_URL_TTL_S);
  if (url === "") throw badResponse();
  return { url };
}
