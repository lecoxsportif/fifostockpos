import { requireAdmin } from "../../../../lib/auth/access";
import { BatchesView } from "./batches-view";

export default async function BatchesPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await requireAdmin();
  const { id } = await params;
  return <BatchesView id={id} />;
}
