import { requireAdmin } from "../../lib/auth/access";

export default async function ShiftsPage() {
  await requireAdmin();
  return (
    <main>
      <h1>Shifts</h1>
      <p>Coming soon.</p>
    </main>
  );
}
