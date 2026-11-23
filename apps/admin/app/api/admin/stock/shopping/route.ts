import { handle } from "../../../../lib/data/server";
import { shoppingList } from "../../../../lib/stock/api";

export const dynamic = "force-dynamic";

export function GET() {
  return handle((token) => shoppingList(token));
}
