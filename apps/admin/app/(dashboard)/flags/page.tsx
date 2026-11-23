import { requireAdmin } from "../../lib/auth/access";
import { FlagsView } from "./flags-view";

export default async function FlagsPage() {
  await requireAdmin();
  return <FlagsView />;
}
