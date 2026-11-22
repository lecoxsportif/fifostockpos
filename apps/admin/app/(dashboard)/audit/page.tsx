import { requireAdmin } from "../../lib/auth/access";

export default async function AuditPage() {
  await requireAdmin();
  return (
    <main>
      <h1>Audit</h1>
      <p>Coming soon.</p>
    </main>
  );
}
