import { requireAdmin } from "../../lib/auth/access";

export default async function UsersPage() {
  await requireAdmin();
  return (
    <main>
      <h1>Users</h1>
      <p>Coming soon.</p>
    </main>
  );
}
