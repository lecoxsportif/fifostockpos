import { requireAdmin } from "../../../lib/auth/access";
import { AuditEntry } from "./audit-entry";

export default async function AuditEntryPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await requireAdmin();
  const { id } = await params;
  return <AuditEntry id={id} />;
}
