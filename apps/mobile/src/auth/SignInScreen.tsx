import { useRef, useState } from "react";
import { Text, TextInput, View } from "react-native";
import { MSG } from "./messages";
import { useAuthService, useAuthState } from "./provider";
import { Alert, Button, Heading, Screen, styles } from "./ui";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function SignInScreen() {
  const service = useAuthService();
  const state = useAuthState();
  const notice = state.status === "signedOut" ? state.notice : null;

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const sending = useRef(false);

  async function submit() {
    if (sending.current) return;
    const trimmed = email.trim();
    const eErr = trimmed
      ? EMAIL_PATTERN.test(trimmed)
        ? null
        : MSG.invalidEmail
      : MSG.enterEmail;
    const pErr = password ? null : MSG.enterPassword;
    setEmailError(eErr);
    setPasswordError(pErr);
    setBanner(null);
    if (eErr || pErr) return;
    sending.current = true;
    setPending(true);
    try {
      const result = await service.signIn(trimmed, password);
      if (!result.ok) setBanner(result.message);
    } finally {
      sending.current = false;
      setPending(false);
    }
  }

  return (
    <Screen>
      <Heading>FIFO Stock &amp; POS</Heading>
      <Text style={styles.sub}>Sign in</Text>
      {notice ? (
        <Text accessibilityRole="alert" style={styles.notice}>
          {notice}
        </Text>
      ) : null}
      <View style={{ gap: 4 }}>
        <Text style={styles.label}>Email</Text>
        <TextInput
          accessibilityLabel="Email"
          style={styles.input}
          value={email}
          onChangeText={(v) => {
            setEmail(v);
            setEmailError(null);
          }}
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="email"
          textContentType="emailAddress"
        />
        {emailError ? (
          <Text style={styles.fieldError}>{emailError}</Text>
        ) : null}
      </View>
      <View style={{ gap: 4 }}>
        <Text style={styles.label}>Password</Text>
        <TextInput
          accessibilityLabel="Password"
          style={styles.input}
          value={password}
          onChangeText={(v) => {
            setPassword(v);
            setPasswordError(null);
          }}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="password"
          textContentType="password"
        />
        {passwordError ? (
          <Text style={styles.fieldError}>{passwordError}</Text>
        ) : null}
      </View>
      <Button
        title={pending ? "Signing in..." : "Sign in"}
        disabled={pending}
        onPress={() => void submit()}
      />
      {banner ? <Alert>{banner}</Alert> : null}
    </Screen>
  );
}
