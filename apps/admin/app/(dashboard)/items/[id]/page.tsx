import { requireAdmin } from "../../../lib/auth/access";
import { EditItem } from "./edit-item";

export default async function EditItemPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await requireAdmin();
  const { id } = await params;
  return <EditItem id={id} />;
}
