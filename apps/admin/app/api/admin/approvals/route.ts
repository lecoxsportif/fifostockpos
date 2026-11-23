import { loadQueue } from "../../../lib/approvals/api";
import { handle } from "../../../lib/data/server";

export const dynamic = "force-dynamic";

export function GET() {
  return handle(loadQueue);
}
