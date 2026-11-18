import type { ReactNode } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { Alert, Button } from "../../auth/ui";
import type { StockList } from "./useStockList";

/** Loading, first-load error, refresh warning and empty text, around the rows. */
export function ListState<T extends { id: string }>({
  list,
  empty,
  children,
}: {
  list: StockList<T>;
  empty: string;
  children: ReactNode;
}) {
  if (list.phase === "loading")
    return (
      <View accessibilityLiveRegion="polite" style={{ gap: 12 }}>
        <ActivityIndicator accessibilityLabel="Loading" />
        <Text>Loading...</Text>
      </View>
    );
  if (list.phase === "error")
    return (
      <View style={{ gap: 12 }}>
        <Alert>Could not load the list</Alert>
        <Button title="Try again" onPress={list.retry} />
      </View>
    );
  return (
    <View style={{ gap: 12 }}>
      {list.refreshFailed ? (
        <Alert>Could not refresh. Showing the last list</Alert>
      ) : null}
      {list.rows.length === 0 ? <Text>{empty}</Text> : null}
      {children}
    </View>
  );
}
