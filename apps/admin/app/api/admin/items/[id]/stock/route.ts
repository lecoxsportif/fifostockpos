import { handle } from "../../../../../lib/data/server";
import { itemStock } from "../../../../../lib/items/api";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  return handle((token) => itemStock(token, id));
}
