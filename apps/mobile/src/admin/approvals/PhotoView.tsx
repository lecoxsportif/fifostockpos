import { useEffect, useRef, useState } from "react";
import { Image, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { Alert, Button } from "../../auth/ui";
import { getAdminApi } from "../../runtime";
import { AdminApiError } from "../api";
import { PHOTO_URL_REUSE_S, PHOTO_URL_TTL_S } from "../constants";

/** Signed URLs by submission id with the time they were signed. Memory only. */
export type PhotoUrlCache = Map<string, { url: string; at: number }>;

type State =
  { kind: "loading" } | { kind: "error" } | { kind: "ready"; url: string };

/**
 * A Makola photo. The signed URL is never shown, logged or stored; it is reused while
 * it is younger than `PHOTO_URL_REUSE_S`, and `Retry` always signs a new one.
 */
export function PhotoView({
  submissionId,
  itemName,
  photoPath,
  cache,
  reportError,
}: {
  submissionId: string;
  itemName: string;
  photoPath: string | null;
  cache: PhotoUrlCache;
  reportError: (e: unknown) => void;
}) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [open, setOpen] = useState(false);
  const [modalState, setModalState] = useState<State>({ kind: "loading" });
  const mounted = useRef(true);
  const seq = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** A cached URL younger than the reuse time, or a new one (always when `fresh`). */
  async function urlFor(fresh: boolean): Promise<string> {
    const hit = cache.get(submissionId);
    if (!fresh && hit && Date.now() - hit.at < PHOTO_URL_REUSE_S * 1000)
      return hit.url;
    const url = await getAdminApi().signStoragePath(
      "purchase-photos",
      photoPath as string,
      PHOTO_URL_TTL_S,
    );
    cache.set(submissionId, { url, at: Date.now() });
    return url;
  }

  /** Resolves the URL into both views; the latest call wins. */
  async function load(fresh: boolean, modal: boolean) {
    const mine = ++seq.current;
    setState({ kind: "loading" });
    if (modal) setModalState({ kind: "loading" });
    try {
      const url = await urlFor(fresh);
      if (!mounted.current || mine !== seq.current) return;
      setState({ kind: "ready", url });
      if (modal) setModalState({ kind: "ready", url });
    } catch (e) {
      if (!mounted.current || mine !== seq.current) return;
      if (e instanceof AdminApiError) {
        if (e.kind === "offline" || e.kind === "timeout") reportError(e);
      }
      setState({ kind: "error" });
      if (modal) setModalState({ kind: "error" });
    }
  }

  useEffect(() => {
    if (photoPath !== null) void load(false, false);
    // Signed when the card first renders, not on every list refresh.
  }, [submissionId]);

  if (photoPath === null) return <Text>No photo</Text>;

  const enlarge = () => {
    setOpen(true);
    const hit = cache.get(submissionId);
    const stale = !hit || Date.now() - hit.at >= PHOTO_URL_REUSE_S * 1000;
    if (stale || state.kind !== "ready") void load(false, true);
    else setModalState({ kind: "ready", url: hit.url });
  };

  const fail = () => {
    setState({ kind: "error" });
    setModalState((m) => (m.kind === "ready" ? { kind: "error" } : m));
  };

  const retry = () => void load(true, open);

  const failed = (
    <View style={styles.gap}>
      <Alert>Photo could not be loaded</Alert>
      <Button title="Retry" onPress={retry} />
    </View>
  );

  return (
    <View style={styles.gap}>
      {state.kind === "loading" ? (
        open ? null : (
          <Text>Loading photo...</Text>
        )
      ) : state.kind === "error" ? (
        open ? null : (
          failed
        )
      ) : (
        <Pressable
          accessibilityRole="imagebutton"
          accessibilityLabel={`Photo for ${itemName}, tap to enlarge`}
          onPress={enlarge}
          style={styles.thumb}
        >
          <Image
            testID="photo-thumb"
            source={{ uri: state.url }}
            resizeMode="contain"
            onError={fail}
            style={styles.thumb}
          />
        </Pressable>
      )}
      <Modal
        testID="photo-modal"
        visible={open}
        animationType="fade"
        onRequestClose={() => setOpen(false)}
      >
        <View style={styles.modal}>
          {modalState.kind === "ready" ? (
            <Image
              testID="photo-full"
              source={{ uri: modalState.url }}
              resizeMode="contain"
              onError={fail}
              style={styles.full}
            />
          ) : modalState.kind === "loading" ? (
            <Text style={styles.onBlack}>Loading photo...</Text>
          ) : (
            failed
          )}
          <View style={styles.closeWrap}>
            <Button title="Close" secondary onPress={() => setOpen(false)} />
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  gap: { gap: 8 },
  thumb: { height: 200, width: "100%" },
  modal: { flex: 1, backgroundColor: "#000", padding: 12, gap: 12 },
  full: { flex: 1, width: "100%" },
  closeWrap: { backgroundColor: "#fff", borderRadius: 6 },
  onBlack: { color: "#fff", fontSize: 16 },
});
