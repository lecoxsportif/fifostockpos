import { bodyOf, handle } from "../../../lib/data/server";
import { listUsers, userAction } from "../../../lib/users/api";

export const dynamic = "force-dynamic";

export function GET() {
  return handle((token) => listUsers(token));
}

export async function POST(request: Request) {
  const body = await bodyOf(request);
  return handle((token) => userAction(token, body));
}
