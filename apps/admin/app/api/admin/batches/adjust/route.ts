import { bodyOf, handle } from "../../../../lib/data/server";
import { adjustStock } from "../../../../lib/stock/batches-api";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const body = await bodyOf(request);
  return handle((token) => adjustStock(token, body));
}
