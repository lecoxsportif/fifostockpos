import { requireAdmin } from "../../../lib/auth/access";
import { FlagRecordView } from "./flag-record-view";

export default async function FlagRecordPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await requireAdmin();
  const { id } = await params;
  return <FlagRecordView id={id} />;
}
