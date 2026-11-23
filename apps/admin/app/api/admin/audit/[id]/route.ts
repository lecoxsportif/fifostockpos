import { getAudit } from "../../../../lib/audit/api";
import { handle } from "../../../../lib/data/server";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  return handle((token) => getAudit(token, id));
}
