import { badResponse } from "./types";

/** The array of a JSON answer; anything else is `bad_response`. */
export function jsonArray(text: string): unknown[] {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw badResponse();
  }
  if (!Array.isArray(body)) throw badResponse();
  return body;
}
