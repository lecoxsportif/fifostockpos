import { requireAdmin } from "../../lib/auth/access";
import { StockView } from "./stock-view";

export default async function StockPage() {
  await requireAdmin();
  return <StockView />;
}
