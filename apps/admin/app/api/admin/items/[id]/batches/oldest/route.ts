import { handle } from "../../../../../../lib/data/server";
import { oldestBatches } from "../../../../../../lib/stock/batches-api";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  return handle((token) => oldestBatches(token, id));
}
