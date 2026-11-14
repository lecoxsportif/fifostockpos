import * as SecureStore from "expo-secure-store";
import type { KeyValueStore } from "./types";

/** The only runtime import of expo-secure-store (Android Keystore / iOS Keychain). */
export function createSecureStore(): KeyValueStore {
  return {
    getItem: (key) => SecureStore.getItemAsync(key),
    setItem: (key, value) => SecureStore.setItemAsync(key, value),
    deleteItem: (key) => SecureStore.deleteItemAsync(key),
  };
}
