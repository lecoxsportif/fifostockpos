import { handle } from "../../../../lib/data/server";
import { listCashiers } from "../../../../lib/shifts/api";

export const dynamic = "force-dynamic";

export function GET() {
  return handle((token) => listCashiers(token));
}
