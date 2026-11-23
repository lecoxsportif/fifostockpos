import { handle } from "../../../../../lib/data/server";
import { listSales } from "../../../../../lib/shifts/api";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const query = new URL(request.url).searchParams;
  return handle((token) => listSales(token, id, query));
}
