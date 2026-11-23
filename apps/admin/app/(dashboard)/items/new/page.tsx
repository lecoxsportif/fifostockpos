import { requireAdmin } from "../../../lib/auth/access";
import { ItemEditor } from "../item-editor";

export default async function NewItemPage() {
  await requireAdmin();
  return <ItemEditor />;
}
