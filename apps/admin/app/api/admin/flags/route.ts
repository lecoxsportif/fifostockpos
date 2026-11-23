import { handle } from "../../../lib/data/server";
import { listFlags } from "../../../lib/flags/api";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  return handle((token) => listFlags(token, query));
}
