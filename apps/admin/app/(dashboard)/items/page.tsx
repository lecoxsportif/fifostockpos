import { requireAdmin } from "../../lib/auth/access";

export default async function ItemsPage() {
  await requireAdmin();
  return (
    <main>
      <h1>Items</h1>
      <p>Coming soon.</p>
    </main>
  );
}
