import { requireAdmin } from "../../lib/auth/access";

export default async function FlagsPage() {
  await requireAdmin();
  return (
    <main>
      <h1>Flags</h1>
      <p>Coming soon.</p>
    </main>
  );
}
