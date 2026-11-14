import { CameraView, useCameraPermissions } from "expo-camera";
import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AppState,
  Image,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { compressPhoto } from "./compress";
import { CAMERA_QUALITY } from "./constants";
import {
  requestLocationPermissionIfUndetermined,
  startGpsRead,
  type Gps,
  type GpsRead,
} from "./location";
import { deleteFile, moveToPhotoDir } from "./storage";

export type LivePhotoResult = {
  path: string;
  capturedAt: string;
  gps: Gps | null;
  gpsMissing: boolean;
};

type Props = {
  onAccept: (result: LivePhotoResult) => void;
  onCancel: () => void;
  isActive?: boolean;
};

type Phase = "preview" | "saving" | "review" | "error";

const MIN_TOUCH = 48;
const SHUTTER_SIZE = 72;

const MSG = {
  waiting: "Waiting for camera access",
  denied:
    "Camera access is turned off. Allow camera access in Settings to take purchase photos.",
  mountError: "The camera could not start. Cancel and try again.",
  saveError: "The photo could not be saved. Try again.",
  hint: "Take a clear photo of the items you bought",
  saving: "Saving photo...",
  gpsSaved: "Location saved",
  gpsMissing: "Location not available. You can still use this photo.",
} as const;

function ActionButton({
  label,
  onPress,
  disabled,
  big,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  big?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={disabled ? { disabled: true } : undefined}
      disabled={disabled}
      onPress={onPress}
      style={[styles.button, big && styles.shutter, disabled && styles.off]}
    >
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

export function LiveCamera({ onAccept, onCancel, isActive = true }: Props) {
  const insets = useSafeAreaInsets();
  const [permission, requestPermission, getPermission] = useCameraPermissions();
  const [appActive, setAppActive] = useState(
    // "unknown" (before the first event) counts as active
    AppState.currentState !== "background" &&
      AppState.currentState !== "inactive",
  );
  const [phase, setPhase] = useState<Phase>("preview");
  const [ready, setReady] = useState(false);
  const [mountError, setMountError] = useState(false);
  const [result, setResult] = useState<LivePhotoResult | null>(null);

  const cameraRef = useRef<CameraView>(null);
  const alive = useRef(true);
  const stopped = useRef(false); // cancelled or unmounted: nothing may be reported any more
  const accepted = useRef(false);
  const latch = useRef(false);
  const askedCamera = useRef(false);
  const askedLocation = useRef(false);
  const unaccepted = useRef<string | null>(null); // review file the caller does not own yet
  const gpsRead = useRef<GpsRead | null>(null);
  const onAcceptRef = useRef(onAccept);
  const onCancelRef = useRef(onCancel);
  useEffect(() => {
    onAcceptRef.current = onAccept;
    onCancelRef.current = onCancel;
  });

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      stopped.current = true;
      gpsRead.current?.cancel();
      if (unaccepted.current && !accepted.current)
        deleteFile(unaccepted.current);
      unaccepted.current = null;
    };
  }, []);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (!alive.current) return;
      setAppActive(state === "active");
      if (state === "active") getPermission().catch(() => undefined);
    });
    return () => sub.remove();
  }, [getPermission]);

  const status = permission?.status ?? null;
  useEffect(() => {
    if (status === "undetermined" && !askedCamera.current) {
      askedCamera.current = true;
      requestPermission().catch(() => undefined);
    }
  }, [status, requestPermission]);

  const showCamera =
    status === "granted" &&
    isActive &&
    appActive &&
    !mountError &&
    (phase === "preview" || phase === "saving");

  useEffect(() => {
    if (!showCamera) setReady(false);
  }, [showCamera]);

  useEffect(() => {
    if (showCamera && !askedLocation.current) {
      askedLocation.current = true;
      void requestLocationPermissionIfUndetermined();
    }
  }, [showCamera]);

  const capture = () => {
    if (latch.current || !ready || !showCamera) return;
    latch.current = true;
    // Read once, here, before the picture is requested (not when it resolves).
    const capturedAt = new Date().toISOString();
    setPhase("saving");

    const camera = cameraRef.current;
    const gps = startGpsRead();
    gpsRead.current = gps;

    void (async () => {
      let raw: string | null = null;
      let compressed: string | null = null;
      let finalUri: string | null = null;
      try {
        if (!camera) throw new Error("no camera");
        const picture = await camera.takePictureAsync({
          quality: CAMERA_QUALITY,
          skipProcessing: false,
          exif: false,
          base64: false,
        });
        if (!picture?.uri) throw new Error("no picture");
        raw = picture.uri;
        if (stopped.current) return;
        compressed = await compressPhoto(raw, picture.width, picture.height);
        if (!compressed) throw new Error("too large");
        if (stopped.current) return;
        finalUri = await moveToPhotoDir(compressed);
        compressed = null;
        const position = await gps.promise;
        if (stopped.current) return;
        const photo: LivePhotoResult = {
          path: finalUri,
          capturedAt,
          gps: position,
          gpsMissing: position === null,
        };
        unaccepted.current = finalUri;
        finalUri = null;
        setResult(photo);
        setPhase("review");
      } catch {
        if (!stopped.current && alive.current) {
          latch.current = false;
          setPhase("error");
        }
      } finally {
        gps.cancel();
        if (raw) deleteFile(raw);
        if (compressed) deleteFile(compressed);
        if (finalUri) deleteFile(finalUri);
      }
    })();
  };

  const retake = () => {
    if (unaccepted.current) deleteFile(unaccepted.current);
    unaccepted.current = null;
    latch.current = false;
    setResult(null);
    setPhase("preview");
  };

  const tryAgain = () => {
    latch.current = false;
    setPhase("preview");
  };

  const accept = () => {
    if (!result || accepted.current || stopped.current) return;
    accepted.current = true;
    unaccepted.current = null;
    onAcceptRef.current(result);
  };

  const cancel = () => {
    if (stopped.current) return;
    stopped.current = true;
    gpsRead.current?.cancel();
    if (unaccepted.current) deleteFile(unaccepted.current);
    unaccepted.current = null;
    onCancelRef.current();
  };

  const handleMountError = useCallback(() => {
    if (alive.current) setMountError(true);
  }, []);
  const handleReady = useCallback(() => {
    if (alive.current) setReady(true);
  }, []);

  let message: string | null = null;
  let buttons: ReactNode = null;
  if (mountError) message = MSG.mountError;
  else if (status === "denied") {
    message = MSG.denied;
    buttons = (
      <ActionButton
        label="Open settings"
        onPress={() => {
          Linking.openSettings().catch(() => undefined);
        }}
      />
    );
  } else if (status !== "granted") message = MSG.waiting;
  else if (phase === "error") {
    message = MSG.saveError;
    buttons = <ActionButton label="Try again" onPress={tryAgain} />;
  }

  const cancelButton = <ActionButton label="Cancel" onPress={cancel} />;
  const bar = { bottom: insets.bottom + 16, left: insets.left + 16 };

  if (phase === "review" && result && !message) {
    return (
      <View style={styles.root}>
        <Image
          accessible
          source={{ uri: result.path }}
          accessibilityRole="image"
          accessibilityLabel="Photo preview"
          resizeMode="contain"
          style={StyleSheet.absoluteFill}
        />
        <Text style={[styles.hint, { top: insets.top + 16 }]}>
          {result.gpsMissing ? MSG.gpsMissing : MSG.gpsSaved}
        </Text>
        <View style={[styles.bar, bar]}>
          <ActionButton label="Retake" onPress={retake} />
          <ActionButton label="Use photo" onPress={accept} />
          {cancelButton}
        </View>
      </View>
    );
  }

  if (showCamera) {
    return (
      <View style={styles.root}>
        <CameraView
          ref={cameraRef}
          style={StyleSheet.absoluteFill}
          facing="back"
          mode="picture"
          flash="off"
          onCameraReady={handleReady}
          onMountError={handleMountError}
        />
        <Text style={[styles.hint, { top: insets.top + 16 }]}>
          {phase === "saving" ? MSG.saving : MSG.hint}
        </Text>
        <View style={[styles.bar, bar]}>
          <ActionButton
            label="Take photo"
            big
            disabled={!ready || phase === "saving"}
            onPress={capture}
          />
          {cancelButton}
        </View>
      </View>
    );
  }

  return (
    <View style={styles.root}>
      <View style={styles.center}>
        {message ? <Text style={styles.message}>{message}</Text> : null}
        {buttons}
        {cancelButton}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#000" },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
    gap: 16,
  },
  message: { color: "#fff", fontSize: 18, textAlign: "center" },
  hint: {
    position: "absolute",
    alignSelf: "center",
    color: "#fff",
    fontSize: 16,
    textAlign: "center",
    backgroundColor: "rgba(0,0,0,0.6)",
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  bar: {
    position: "absolute",
    right: 16,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
  },
  button: {
    minHeight: MIN_TOUCH,
    minWidth: MIN_TOUCH,
    paddingHorizontal: 20,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
    borderColor: "#fff",
    borderRadius: 8,
    backgroundColor: "rgba(0,0,0,0.6)",
  },
  shutter: { minHeight: SHUTTER_SIZE, minWidth: SHUTTER_SIZE },
  off: { opacity: 0.5 },
  buttonText: { color: "#fff", fontSize: 16, fontWeight: "600" },
});
