import { handle } from "../../../../lib/data/server";
import { getShift } from "../../../../lib/shifts/api";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  return handle((token) => getShift(token, id));
}
