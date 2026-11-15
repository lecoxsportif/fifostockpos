import { Stack } from "expo-router";
import { AdminProvider } from "../../../../src/admin/connection";

/** Every Admin request lives under this provider, so a non-Admin never reaches it. */
export default function AdminAreaLayout() {
  return (
    <AdminProvider>
      <Stack screenOptions={{ headerShown: false }} />
    </AdminProvider>
  );
}
