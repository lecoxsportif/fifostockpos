import { isUuid, read, rpc } from "../data/server";
import { ApiFail, badInput } from "../data/types";
import {
  FLAG_TYPES,
  flagPath,
  flagsPath,
  parseFlags,
  type FlagRow,
  type FlagStatus,
  type FlagType,
} from "./model";
import { parseRecord, recordPath, type RecordView } from "./record";

/** One page of flags: the query comes from the browser, so every part is checked. */
export async function listFlags(
  token: string,
  query: URLSearchParams,
): Promise<{ rows: FlagRow[] }> {
  const status = query.get("status");
  const type = query.get("type");
  const limit = Number(query.get("limit") ?? "");
  const offset = Number(query.get("offset") ?? "0");
  if (status !== "open" && status !== "resolved") throw badInput();
  if (type !== null && !(FLAG_TYPES as readonly string[]).includes(type))
    throw badInput();
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw badInput();
  if (!Number.isInteger(offset) || offset < 0) throw badInput();
  try {
    const answer = await read(
      token,
      flagsPath(status as FlagStatus, type as FlagType | null, limit, offset),
    );
    return { rows: parseFlags(answer.text) };
  } catch (e) {
    // The list shrank below the offset: nothing more to show.
    if (e instanceof ApiFail && e.fail.code === "PGRST103" && offset > 0)
      return { rows: [] };
    throw e;
  }
}

export interface FlagDetail {
  /** Null when there is no flag with this id */
  flag: FlagRow | null;
  /** `view` null: the record could not be found. `failed`: the read of the record failed. */
  record: { view: RecordView | null; failed: boolean } | null;
}

/** A flag and the record it points at; a failed record read keeps the flag. */
export async function flagDetail(
  token: string,
  id: string,
): Promise<FlagDetail> {
  if (!isUuid(id)) return { flag: null, record: null };
  const flag = parseFlags((await read(token, flagPath(id))).text)[0];
  if (!flag) return { flag: null, record: null };
  const path = recordPath(flag);
  if (path === null)
    return { flag, record: { view: { lines: [] }, failed: false } };
  try {
    const view = parseRecord(flag, (await read(token, path)).text);
    return { flag, record: { view, failed: false } };
  } catch (e) {
    // A session that ended or lost access must reach the page; anything else is a failed read.
    if (
      e instanceof ApiFail &&
      (e.fail.kind === "unauthorized" || e.fail.kind === "forbidden")
    )
      throw e;
    return { flag, record: { view: null, failed: true } };
  }
}

/** `resolve_flag`: the note is sent as typed, not trimmed. */
export async function resolveFlag(
  token: string,
  id: string,
  body: Record<string, unknown> | null,
): Promise<{ done: true }> {
  const note = body?.note;
  if (!isUuid(id) || typeof note !== "string" || note.trim() === "")
    throw badInput();
  await rpc(token, "resolve_flag", { flag_id: id, note });
  return { done: true };
}
