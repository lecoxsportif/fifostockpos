import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { AppState } from "react-native";

/** Whether the screen has focus and the app is in the foreground (polling runs only then). */
export function useActive(): boolean {
  const [focused, setFocused] = useState(false);
  const [foreground, setForeground] = useState(
    // "unknown" before the first change event on some platforms: not a background.
    AppState.currentState !== "background" &&
      AppState.currentState !== "inactive",
  );
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) =>
      setForeground(s === "active"),
    );
    return () => sub?.remove();
  }, []);
  return focused && foreground;
}
