import { requireAdmin } from "../../lib/auth/access";
import { ShiftsView } from "./shifts-view";

export default async function ShiftsPage() {
  await requireAdmin();
  return <ShiftsView />;
}
