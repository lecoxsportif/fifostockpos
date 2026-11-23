import { requireAdmin } from "../../../lib/auth/access";
import { NewUser } from "./new-user";

export default async function NewUserPage() {
  await requireAdmin();
  return <NewUser />;
}
