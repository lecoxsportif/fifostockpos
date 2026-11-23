import { handle } from "../../../../lib/data/server";
import { lowStock } from "../../../../lib/stock/api";

export const dynamic = "force-dynamic";

export function GET() {
  return handle((token) => lowStock(token));
}
