import { handle } from "../../../../lib/data/server";
import { lookupItem } from "../../../../lib/items/api";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  return handle((token) => lookupItem(token, query));
}
