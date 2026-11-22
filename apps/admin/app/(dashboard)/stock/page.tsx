import { requireAdmin } from "../../lib/auth/access";

export default async function StockPage() {
  await requireAdmin();
  return (
    <main>
      <h1>Stock</h1>
      <p>Coming soon.</p>
    </main>
  );
}
