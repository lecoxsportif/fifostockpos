import { handle } from "../../../lib/data/server";
import { listShifts } from "../../../lib/shifts/api";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  return handle((token) => listShifts(token, query));
}
