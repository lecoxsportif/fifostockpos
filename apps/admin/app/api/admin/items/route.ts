import { bodyOf, handle } from "../../../lib/data/server";
import { createItem, listItems } from "../../../lib/items/api";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  return handle((token) => listItems(token, query));
}

export async function POST(request: Request) {
  const body = await bodyOf(request);
  return handle((token) => createItem(token, body));
}
