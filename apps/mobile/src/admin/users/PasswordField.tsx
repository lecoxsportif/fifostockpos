import { useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import { Button, styles as ui } from "../../auth/ui";

/** A password input that is hidden until the Admin asks to see it. */
export function PasswordField({
  label,
  value,
  onChange,
  error,
}: {
  label: string;
  value: string;
  onChange: (text: string) => void;
  error?: string | null;
}) {
  const [shown, setShown] = useState(false);
  return (
    <View style={styles.field}>
      <Text style={ui.label}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChange}
        secureTextEntry={!shown}
        autoCapitalize="none"
        autoCorrect={false}
        style={ui.input}
      />
      {error ? (
        <Text accessibilityRole="alert" style={ui.fieldError}>
          {error}
        </Text>
      ) : null}
      <Button
        title={shown ? "Hide password" : "Show password"}
        secondary
        onPress={() => setShown((s) => !s)}
      />
    </View>
  );
}

const styles = StyleSheet.create({ field: { gap: 4 } });
