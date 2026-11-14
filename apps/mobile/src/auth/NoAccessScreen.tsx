import { useRef, useState } from "react";
import { Text } from "react-native";
import { MSG } from "./messages";
import { useAuthService } from "./provider";
import { SignOutButton } from "./SignOutButton";
import { Alert, Button, Heading, Screen, styles } from "./ui";

export function NoAccessScreen() {
  const service = useAuthService();
  const [message, setMessage] = useState<string | null>(null);
  const checking = useRef(false);

  async function check() {
    if (checking.current) return;
    checking.current = true;
    setMessage(null);
    try {
      const result = await service.refreshProfile();
      if (result === "offline") setMessage(MSG.checkOffline);
      else if (result === "failed") setMessage(MSG.checkFailed);
    } finally {
      checking.current = false;
    }
  }

  return (
    <Screen>
      <Heading>No access</Heading>
      <Text style={styles.sub}>
        Your account does not have access to this app. Contact the owner.
      </Text>
      <Button title="Check again" onPress={() => void check()} />
      {message ? <Alert>{message}</Alert> : null}
      <SignOutButton />
    </Screen>
  );
}
