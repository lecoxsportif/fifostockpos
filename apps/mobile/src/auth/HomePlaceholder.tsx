import { Text } from "react-native";
import { useAuthState } from "./provider";
import { SignOutButton } from "./SignOutButton";
import { Heading, Screen, styles } from "./ui";

/** Titled placeholder for a role's home until #31, #27 and #36 replace it. */
export function HomePlaceholder({ title }: { title: string }) {
  const state = useAuthState();
  const email = state.status === "signedIn" ? state.email : "";
  return (
    <Screen>
      <Heading>{title}</Heading>
      <Text style={styles.sub}>{`Signed in as ${email}`}</Text>
      <SignOutButton />
    </Screen>
  );
}
