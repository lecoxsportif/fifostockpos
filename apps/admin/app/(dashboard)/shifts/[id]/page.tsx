import { requireAdmin } from "../../../lib/auth/access";
import { ShiftDetail } from "./shift-detail";

export default async function ShiftPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await requireAdmin();
  const { id } = await params;
  return <ShiftDetail id={id} />;
}
