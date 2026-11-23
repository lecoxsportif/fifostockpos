import { signPhoto } from "../../../lib/approvals/api";
import { bodyOf, handle } from "../../../lib/data/server";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const body = await bodyOf(request);
  return handle((token) => signPhoto(token, body));
}
