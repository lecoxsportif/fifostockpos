import { requireAdmin } from "../../lib/auth/access";
import { ChangePasswordForm } from "./change-password-form";

export default async function AccountPage() {
  await requireAdmin();
  return (
    <main>
      <h1>Account</h1>
      <ChangePasswordForm />
    </main>
  );
}
