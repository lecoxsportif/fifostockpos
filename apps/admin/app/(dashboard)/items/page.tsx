import { requireAdmin } from "../../lib/auth/access";
import { ItemsView } from "./items-view";

export default async function ItemsPage() {
  await requireAdmin();
  return <ItemsView />;
}
