import { handle } from "../../../lib/data/server";
import { report } from "../../../lib/reports/api";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  return handle((token) => report(token, query));
}
