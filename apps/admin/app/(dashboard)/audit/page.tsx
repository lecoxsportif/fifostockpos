import { requireAdmin } from "../../lib/auth/access";
import { AuditView } from "./audit-view";

export default async function AuditPage() {
  await requireAdmin();
  return <AuditView />;
}
