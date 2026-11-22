import { requireAdmin } from "../../lib/auth/access";

export default async function ApprovalsPage() {
  await requireAdmin();
  return (
    <main>
      <h1>Approvals</h1>
      <p>Coming soon.</p>
    </main>
  );
}
