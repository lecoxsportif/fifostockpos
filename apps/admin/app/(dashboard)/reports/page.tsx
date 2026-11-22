import { requireAdmin } from "../../lib/auth/access";

export default async function ReportsPage() {
  await requireAdmin();
  return (
    <main>
      <h1>Reports</h1>
      <p>Coming soon.</p>
    </main>
  );
}
