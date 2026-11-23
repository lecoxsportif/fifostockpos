import { requireAdmin } from "../../lib/auth/access";
import { UsersView } from "./users-view";

export default async function UsersPage() {
  await requireAdmin();
  return <UsersView />;
}
