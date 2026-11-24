import { bodyOf, handle } from "../../../../lib/data/server";
import { mergeItems } from "../../../../lib/items/api";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const body = await bodyOf(request);
  return handle((token) => mergeItems(token, body));
}
