import { listAudit } from "../../../lib/audit/api";
import { handle } from "../../../lib/data/server";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  return handle((token) => listAudit(token, query));
}
