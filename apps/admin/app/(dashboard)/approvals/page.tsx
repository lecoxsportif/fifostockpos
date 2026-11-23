import { requireAdmin } from "../../lib/auth/access";
import { ApprovalsView } from "./approvals-view";

export default async function ApprovalsPage() {
  await requireAdmin();
  return <ApprovalsView />;
}
