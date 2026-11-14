import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

/** Touch targets are at least 48 dp high. */
export const MIN_TOUCH = 48;

export function Screen({ children }: { children: ReactNode }) {
  return <View style={styles.screen}>{children}</View>;
}

export function Heading({ children }: { children: string }) {
  return (
    <Text accessibilityRole="header" style={styles.heading}>
      {children}
    </Text>
  );
}

export function Button({
  title,
  onPress,
  disabled,
  secondary,
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  secondary?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.button,
        secondary ? styles.buttonSecondary : styles.buttonPrimary,
        disabled && styles.buttonDisabled,
      ]}
    >
      <Text style={secondary ? styles.buttonTextSecondary : styles.buttonText}>
        {title}
      </Text>
    </Pressable>
  );
}

/** Messages are words, never colour alone. */
export function Alert({ children }: { children: string }) {
  return (
    <Text accessibilityRole="alert" style={styles.alert}>
      {children}
    </Text>
  );
}

export const styles = StyleSheet.create({
  screen: { flex: 1, padding: 24, gap: 12, justifyContent: "center" },
  heading: { fontSize: 24, fontWeight: "700" },
  sub: { fontSize: 18 },
  label: { fontSize: 14, fontWeight: "600" },
  input: {
    minHeight: MIN_TOUCH,
    borderWidth: 1,
    borderColor: "#555",
    borderRadius: 6,
    paddingHorizontal: 12,
    fontSize: 16,
  },
  fieldError: { fontSize: 14, color: "#b00020", fontWeight: "600" },
  button: {
    minHeight: MIN_TOUCH,
    borderRadius: 6,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
    borderWidth: 1,
    borderColor: "#222",
  },
  buttonPrimary: { backgroundColor: "#222" },
  buttonSecondary: { backgroundColor: "transparent" },
  buttonDisabled: { opacity: 0.5 },
  buttonText: { color: "#fff", fontSize: 16, fontWeight: "600" },
  buttonTextSecondary: { color: "#222", fontSize: 16, fontWeight: "600" },
  alert: {
    fontSize: 15,
    fontWeight: "600",
    color: "#b00020",
    borderWidth: 1,
    borderColor: "#b00020",
    borderRadius: 6,
    padding: 10,
  },
  notice: {
    fontSize: 15,
    borderWidth: 1,
    borderColor: "#555",
    borderRadius: 6,
    padding: 10,
  },
});
