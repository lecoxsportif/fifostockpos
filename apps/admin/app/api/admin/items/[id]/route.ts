import { bodyOf, handle } from "../../../../lib/data/server";
import { getItem, updateItem } from "../../../../lib/items/api";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Ctx) {
  const { id } = await params;
  return handle((token) => getItem(token, id));
}

export async function PATCH(request: Request, { params }: Ctx) {
  const { id } = await params;
  const body = await bodyOf(request);
  return handle((token) => updateItem(token, id, body));
}
