import { router } from "expo-router";
import { View } from "react-native";
import { Button } from "../../auth/ui";
import { AdminScreen } from "../AdminScreen";

/** `/admin/stock`: two buttons, no request. */
export function StockHome() {
  return (
    <AdminScreen title="Stock">
      <View style={{ gap: 12 }}>
        <Button
          title="Low stock alerts"
          onPress={() => router.push("/admin/stock/alerts" as never)}
        />
        <Button
          title="Shopping list"
          onPress={() => router.push("/admin/stock/shopping-list" as never)}
        />
      </View>
    </AdminScreen>
  );
}
