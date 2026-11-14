import { router } from "expo-router";
import { Text } from "react-native";
import { Button, Heading, Screen, styles } from "../auth/ui";

/** Stands in for a screen a later task builds; its route stays the same. */
export function PlaceholderScreen({ title }: { title: string }) {
  return (
    <Screen>
      <Heading>{title}</Heading>
      <Text style={styles.sub}>This screen is not built yet.</Text>
      <Button
        title="Back"
        secondary
        onPress={() => {
          if (router.canGoBack()) router.back();
          else router.replace("/intake");
        }}
      />
    </Screen>
  );
}
