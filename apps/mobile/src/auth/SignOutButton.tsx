import { useRef, useState } from "react";
import { Text, View } from "react-native";
import { useAuthService } from "./provider";
import type { SignOutResult } from "./service";
import { Alert, Button, styles } from "./ui";

type Pending = { pending: number; canDiscard: boolean };

function unsentBody(n: number): string {
  const head =
    n === 1
      ? "1 record has not been sent yet."
      : `${n} records have not been sent to the server yet.`;
  return `${head} Connect to the internet and wait until they are sent, then sign out.`;
}

/** "Sign out" with the messages and dialogs of every way it can be refused. */
export function SignOutButton() {
  const service = useAuthService();
  const busy = useRef(false);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  async function run(discardPending: boolean) {
    if (busy.current) return;
    busy.current = true;
    setMessage(null);
    let result: SignOutResult;
    try {
      result = await service.signOut({ discardPending });
    } finally {
      busy.current = false;
    }
    if (result.kind === "blocked" || result.kind === "failed")
      setMessage(result.message);
    else if (result.kind === "pending")
      setPending({ pending: result.pending, canDiscard: result.canDiscard });
  }

  const closeDialog = () => {
    setPending(null);
    setConfirmDiscard(false);
  };

  return (
    <View style={{ gap: 12 }}>
      <Button title="Sign out" onPress={() => void run(false)} />
      {message ? <Alert>{message}</Alert> : null}
      {pending && !confirmDiscard ? (
        <View accessibilityViewIsModal style={{ gap: 12 }}>
          <Text accessibilityRole="header" style={styles.heading}>
            Records not sent yet
          </Text>
          <Text accessibilityRole="alert" style={styles.notice}>
            {unsentBody(pending.pending)}
          </Text>
          <Button title="OK" onPress={closeDialog} />
          {pending.canDiscard ? (
            <Button
              title="Discard and sign out"
              secondary
              onPress={() => setConfirmDiscard(true)}
            />
          ) : null}
        </View>
      ) : null}
      {pending && confirmDiscard ? (
        <View accessibilityViewIsModal style={{ gap: 12 }}>
          <Text accessibilityRole="alert" style={styles.notice}>
            {`Discard ${pending.pending} unsent records? They will be lost and cannot be recovered.`}
          </Text>
          <Button title="Cancel" secondary onPress={closeDialog} />
          <Button
            title="Discard"
            onPress={() => {
              closeDialog();
              void run(true);
            }}
          />
        </View>
      ) : null}
    </View>
  );
}
