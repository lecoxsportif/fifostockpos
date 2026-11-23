import { read } from "../data/server";
import { ApiFail, badResponse } from "../data/types";
import {
  LIST_PAGE_SIZE,
  alertsPath,
  parseAlerts,
  parseShopping,
  shoppingPath,
  type AlertRow,
  type ShoppingRow,
} from "./lists";

/** More than this many pages means the server ignores `offset`: stop instead of looping. */
const MAX_PAGES = 1000;

/** Reads a view in pages of 1000 until a page has fewer rows (as the phone does, #42). */
async function readAll<T>(
  token: string,
  path: (offset: number) => string,
  parse: (text: string) => T[],
): Promise<T[]> {
  const all: T[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const offset = page * LIST_PAGE_SIZE;
    let rows: T[];
    try {
      rows = parse((await read(token, path(offset))).text);
    } catch (e) {
      // The list ended exactly at a page border: nothing more to read.
      if (e instanceof ApiFail && e.fail.code === "PGRST103" && offset > 0)
        return all;
      throw e;
    }
    all.push(...rows);
    if (rows.length < LIST_PAGE_SIZE) return all;
  }
  throw badResponse();
}

export async function lowStock(token: string): Promise<{ rows: AlertRow[] }> {
  return { rows: await readAll(token, alertsPath, parseAlerts) };
}

export async function shoppingList(
  token: string,
): Promise<{ rows: ShoppingRow[] }> {
  return { rows: await readAll(token, shoppingPath, parseShopping) };
}
