import { router } from "expo-router";
import { useAuthState } from "./provider";
import { Button } from "./ui";

/** The route of the Change password screen inside the user's own group (#71). */
export function changePasswordHref(access: string): string | null {
  switch (access) {
    case "cashier":
      return "/pos/change-password";
    case "buyer":
      return "/intake/change-password";
    case "admin":
      return "/admin/change-password";
    default:
      return null;
  }
}

/** On the three role homes, next to `Sign out`; never on the No access screen. */
export function ChangePasswordButton() {
  const state = useAuthState();
  const href =
    state.status === "signedIn" ? changePasswordHref(state.access) : null;
  if (!href) return null;
  return (
    <Button
      title="Change password"
      secondary
      onPress={() => router.push(href as never)}
    />
  );
}
