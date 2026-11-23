import { requireAdmin } from "../../../lib/auth/access";
import { UserDetail } from "./user-detail";

export default async function UserPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await requireAdmin();
  const { id } = await params;
  return <UserDetail id={id} />;
}
