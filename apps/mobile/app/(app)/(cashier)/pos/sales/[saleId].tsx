import { useLocalSearchParams } from "expo-router";
import { SaleDetailScreen } from "../../../../../src/pos/SaleDetailScreen";

export default function SaleDetailRoute() {
  const { saleId } = useLocalSearchParams<{ saleId: string }>();
  return <SaleDetailScreen saleId={String(saleId ?? "")} />;
}
