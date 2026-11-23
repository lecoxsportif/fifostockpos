import { requireAdmin } from "../../../lib/auth/access";
import { ShoppingView } from "./shopping-view";

export default async function ShoppingListPage() {
  await requireAdmin();
  return <ShoppingView />;
}
