import { handle } from "../../../../../lib/data/server";
import { mergePreview } from "../../../../../lib/items/api";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Ctx) {
  const { id } = await params;
  return handle((token) => mergePreview(token, id));
}
