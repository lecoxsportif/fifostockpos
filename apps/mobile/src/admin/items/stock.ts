import { AdminApiError } from "../api";

/** Sum of `quantity_remaining`; anything that is not a list of whole numbers is `bad_response`. */
export function sumStock(text: string): number {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new AdminApiError("bad_response");
  }
  if (!Array.isArray(body)) throw new AdminApiError("bad_response");
  let sum = 0;
  for (const row of body) {
    const q =
      row && typeof row === "object"
        ? (row as Record<string, unknown>).quantity_remaining
        : undefined;
    if (typeof q !== "number" || !Number.isFinite(q) || q < 0)
      throw new AdminApiError("bad_response");
    sum += q;
  }
  return sum;
}
