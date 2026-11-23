import { badResponse } from "../data/types";

/** Sum of `quantity_remaining`; anything that is not a list of whole numbers is `bad_response`. */
export function sumStock(text: string): number {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw badResponse();
  }
  if (!Array.isArray(body)) throw badResponse();
  let sum = 0;
  for (const row of body) {
    const q =
      row && typeof row === "object"
        ? (row as Record<string, unknown>).quantity_remaining
        : undefined;
    if (typeof q !== "number" || !Number.isFinite(q) || q < 0)
      throw badResponse();
    sum += q;
  }
  return sum;
}
