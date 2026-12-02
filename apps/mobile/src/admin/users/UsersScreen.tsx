import { router, useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Alert, Button, MIN_TOUCH } from "../../auth/ui";
import { getAdminApi } from "../../runtime";
import { AdminScreen } from "../AdminScreen";
import { useAdminConnection } from "../connection";
import { mapUserError } from "./errors";
import { parseUserList, roleText, type UserList } from "./model";

/** Loads the user list; the newest call wins and a failure never keeps an old list. */
export function useUserList() {
  const { reportError } = useAdminConnection();
  const [data, setData] = useState<UserList | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const generation = useRef(0);
  const mounted = useRef(true);
  const reportRef = useRef(reportError);
  reportRef.current = reportError;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    const mine = ++generation.current;
    setLoading(true);
    setFailed(false);
    setData(null);
    try {
      const res = await getAdminApi().invokeFunction("admin-users", {
        action: "list",
      });
      const list = parseUserList(await res.text());
      if (!mounted.current || mine !== generation.current) return;
      if (list === null) setFailed(true);
      else setData(list);
    } catch (e) {
      if (!mounted.current || mine !== generation.current) return;
      if (mapUserError(e).connection) reportRef.current(e);
      setFailed(true);
    } finally {
      if (mounted.current && mine === generation.current) setLoading(false);
    }
  }, []);

  return { data, loading, failed, load };
}

/** `/admin/users`: one row per user. Reloads whenever the screen gains focus. */
export function UsersScreen() {
  const { status } = useAdminConnection();
  const { data, loading, failed, load } = useUserList();
  const statusRef = useRef(status);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  // The connection came back while the load had failed: load again.
  useEffect(() => {
    const before = statusRef.current;
    statusRef.current = status;
    if (before === "offline" && status === "online" && failed) void load();
  }, [status, failed, load]);

  return (
    <AdminScreen title="Users" onRefresh={() => void load()}>
      <Button
        title="New user"
        onPress={() => router.push("/admin/users/new" as never)}
      />
      {loading ? <Text>Loading...</Text> : null}
      {failed ? (
        <View style={styles.gap}>
          <Alert>Could not load the users</Alert>
          <Button title="Try again" onPress={() => void load()} />
        </View>
      ) : null}
      {data
        ? data.users.map((u) => (
            <Pressable
              key={u.id}
              accessibilityRole="button"
              accessibilityLabel={`Open ${u.email}`}
              onPress={() => router.push(`/admin/users/${u.id}` as never)}
              style={styles.row}
            >
              {u.display_name ? (
                <Text style={styles.email}>{u.display_name}</Text>
              ) : null}
              <Text style={u.display_name ? undefined : styles.email}>
                {u.email}
              </Text>
              <Text>{`${roleText(u.role)} - ${u.active ? "Active" : "Inactive"}`}</Text>
              {u.id === data.self ? <Text style={styles.you}>You</Text> : null}
            </Pressable>
          ))
        : null}
    </AdminScreen>
  );
}

const styles = StyleSheet.create({
  gap: { gap: 12 },
  row: {
    minHeight: MIN_TOUCH,
    borderWidth: 1,
    borderColor: "#555",
    borderRadius: 6,
    padding: 10,
    gap: 2,
  },
  email: { fontSize: 16, fontWeight: "600" },
  you: { fontSize: 13, fontWeight: "700" },
});
