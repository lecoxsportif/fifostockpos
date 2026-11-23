import { handle } from "../../../../lib/data/server";
import { flagDetail } from "../../../../lib/flags/api";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  return handle((token) => flagDetail(token, id));
}
