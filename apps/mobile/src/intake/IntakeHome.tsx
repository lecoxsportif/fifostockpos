import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text } from "react-native";
import { useAuthState } from "../auth/provider";
import { ChangePasswordButton } from "../auth/ChangePasswordButton";
import { SignOutButton } from "../auth/SignOutButton";
import { Button, Heading, MIN_TOUCH, styles } from "../auth/ui";
import { usePendingSummary } from "./usePendingSummary";

const CARD_MIN_HEIGHT = 96;

function OptionCard({
  title,
  text,
  onPress,
}: {
  title: string;
  text: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityHint={text}
      onPress={onPress}
      style={local.card}
    >
      <Text style={local.cardTitle}>{title}</Text>
      <Text style={local.cardText}>{text}</Text>
    </Pressable>
  );
}

export function IntakeHome() {
  const state = useAuthState();
  const email = state.status === "signedIn" ? state.email : "";
  const { pending, failed } = usePendingSummary();

  // "Purchase saved" arrives as a route param, is shown once, and goes when the
  // buyer leaves this screen.
  const { saved } = useLocalSearchParams<{ saved?: string }>();
  const [showSaved, setShowSaved] = useState(false);
  useEffect(() => {
    if (saved === "1") {
      setShowSaved(true);
      router.setParams({ saved: undefined });
    }
  }, [saved]);
  useFocusEffect(useCallback(() => () => setShowSaved(false), []));

  // One push per visit: a double tap must not stack the screen twice.
  const pushed = useRef(false);
  useFocusEffect(
    useCallback(() => {
      pushed.current = false;
    }, []),
  );
  const open = (
    href: "/intake/melchior" | "/intake/makola" | "/intake/submissions",
  ) => {
    if (pushed.current) return;
    pushed.current = true;
    router.push(href);
  };

  const countText =
    pending === null
      ? null
      : pending > 0
        ? `${pending} waiting to upload`
        : failed === null || failed > 0
          ? null
          : "All synced";

  return (
    <ScrollView contentContainerStyle={local.content}>
      <Heading>Intake home</Heading>
      <Text style={styles.sub}>{`Signed in as ${email}`}</Text>
      {showSaved ? (
        <Text accessibilityRole="alert" style={styles.notice}>
          Purchase saved. It will go to the Admin for approval.
        </Text>
      ) : null}
      <Text style={styles.sub}>Choose how you are buying</Text>
      <OptionCard
        title="Melchior"
        text="Scan a barcode at a retail store"
        onPress={() => open("/intake/melchior")}
      />
      <OptionCard
        title="Makola"
        text="Take a photo at the market"
        onPress={() => open("/intake/makola")}
      />
      <Button
        title="My submissions"
        secondary
        onPress={() => open("/intake/submissions")}
      />
      {countText ? (
        <Text accessibilityLiveRegion="polite" style={styles.sub}>
          {countText}
        </Text>
      ) : null}
      {failed !== null && failed > 0 ? (
        <Pressable
          accessibilityRole="link"
          onPress={() => open("/intake/submissions")}
          style={local.link}
        >
          <Text style={styles.sub}>
            {`${failed} failed to upload. See My submissions.`}
          </Text>
        </Pressable>
      ) : null}
      <ChangePasswordButton />
      <SignOutButton />
    </ScrollView>
  );
}

const local = StyleSheet.create({
  content: { padding: 24, gap: 12, flexGrow: 1, justifyContent: "center" },
  card: {
    minHeight: Math.max(CARD_MIN_HEIGHT, MIN_TOUCH),
    borderRadius: 6,
    borderWidth: 1,
    borderColor: "#222",
    padding: 16,
    justifyContent: "center",
    gap: 4,
  },
  link: { minHeight: MIN_TOUCH, justifyContent: "center" },
  cardTitle: { fontSize: 20, fontWeight: "700", color: "#222" },
  cardText: { fontSize: 16, color: "#222" },
});
