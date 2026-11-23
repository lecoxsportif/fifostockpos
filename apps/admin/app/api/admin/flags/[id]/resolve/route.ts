import { bodyOf, handle } from "../../../../../lib/data/server";
import { resolveFlag } from "../../../../../lib/flags/api";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const body = await bodyOf(request);
  return handle((token) => resolveFlag(token, id, body));
}
