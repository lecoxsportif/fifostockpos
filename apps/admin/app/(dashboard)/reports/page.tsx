import { requireAdmin } from "../../lib/auth/access";
import { ReportsView } from "./reports-view";

export default async function ReportsPage() {
  await requireAdmin();
  return <ReportsView />;
}
