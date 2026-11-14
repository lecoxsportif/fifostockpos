import { CameraView, useCameraPermissions } from "expo-camera";
import type { ReactNode } from "react";
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import {
  AppState,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  barcodeTypesFor,
  interpretScan,
  type ScanResult,
  type ScannerFormat,
} from "./normalise";

export type BarcodeScannerHandle = { reset(): void };

type Props = {
  formats: readonly ScannerFormat[];
  onScan: (result: ScanResult) => void;
  onClose: () => void;
  isActive?: boolean;
};

const MIN_TOUCH = 48;

const MSG = {
  waiting: "Waiting for camera access",
  denied:
    "Camera access is turned off. Allow camera access in Settings to scan barcodes.",
  mountError: "The camera could not start. Close and try again.",
  noFormats: "No barcode formats selected",
  hint: "Point the camera at a barcode",
} as const;

function ActionButton({
  title,
  label,
  onPress,
  role = "button",
  checked,
}: {
  title: string;
  label: string;
  onPress: () => void;
  role?: "button" | "switch";
  checked?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityLabel={label}
      accessibilityState={checked === undefined ? undefined : { checked }}
      onPress={onPress}
      style={styles.button}
    >
      <Text style={styles.buttonText}>{title}</Text>
    </Pressable>
  );
}

/** Mounted only while the camera may run, so the torch state resets whenever it is unmounted. */
function Preview({
  formats,
  onBarcode,
  onMountError,
  bottomInset,
  topInset,
}: {
  formats: readonly ScannerFormat[];
  onBarcode: (event: { type: string; data: string }) => void;
  onMountError: () => void;
  bottomInset: number;
  topInset: number;
}) {
  const [torch, setTorch] = useState(false);
  return (
    <>
      <CameraView
        style={StyleSheet.absoluteFill}
        facing="back"
        enableTorch={torch}
        barcodeScannerSettings={{ barcodeTypes: barcodeTypesFor(formats) }}
        onBarcodeScanned={onBarcode}
        onMountError={onMountError}
      />
      <Text style={[styles.hint, { top: topInset + 16 }]}>{MSG.hint}</Text>
      <View style={[styles.torch, { bottom: bottomInset + 12 }]}>
        <ActionButton
          role="switch"
          label="Torch"
          checked={torch}
          title={torch ? "Torch on" : "Torch off"}
          onPress={() => setTorch((t) => !t)}
        />
      </View>
    </>
  );
}

export const BarcodeScanner = forwardRef<BarcodeScannerHandle, Props>(
  function BarcodeScanner({ formats, onScan, onClose, isActive = true }, ref) {
    const insets = useSafeAreaInsets();
    const [permission, requestPermission, getPermission] =
      useCameraPermissions();
    const [appActive, setAppActive] = useState(
      // "unknown" (before the first event) counts as active
      AppState.currentState !== "background" &&
        AppState.currentState !== "inactive",
    );
    const [mountError, setMountError] = useState(false);

    const latched = useRef(false);
    const closed = useRef(false);
    const mounted = useRef(true);
    const requested = useRef(false);
    const scanning = useRef(false);
    const onScanRef = useRef(onScan);
    const formatsRef = useRef(formats);

    useEffect(() => {
      onScanRef.current = onScan;
      formatsRef.current = formats;
    });

    useEffect(() => {
      mounted.current = true;
      return () => {
        mounted.current = false;
      };
    }, []);

    useImperativeHandle(ref, () => ({
      reset() {
        latched.current = false;
      },
    }));

    useEffect(() => {
      const sub = AppState.addEventListener("change", (state) => {
        if (!mounted.current) return;
        setAppActive(state === "active");
        if (state === "active") getPermission().catch(() => undefined);
      });
      return () => sub.remove();
    }, [getPermission]);

    const status = permission?.status ?? null;
    useEffect(() => {
      if (status === "undetermined" && !requested.current) {
        requested.current = true;
        requestPermission().catch(() => undefined);
      }
    }, [status, requestPermission]);

    const hasFormats = formats.length > 0;
    const showCamera =
      hasFormats &&
      status === "granted" &&
      isActive &&
      appActive &&
      !mountError;

    useEffect(() => {
      scanning.current = showCamera;
    }, [showCamera]);

    const handleScan = useCallback((event: { type: string; data: string }) => {
      if (!scanning.current || closed.current || !mounted.current) return;
      if (latched.current) return;
      const result = interpretScan(event.type, event.data, formatsRef.current);
      if (!result) return;
      latched.current = true;
      onScanRef.current(result);
    }, []);

    const handleMountError = useCallback(() => {
      if (mounted.current) setMountError(true);
    }, []);

    const close = () => {
      closed.current = true;
      onClose();
    };

    let message: string | null = null;
    let action: ReactNode = null;
    if (!hasFormats) message = MSG.noFormats;
    else if (mountError) message = MSG.mountError;
    else if (status === "denied") {
      message = MSG.denied;
      action = (
        <ActionButton
          title="Open settings"
          label="Open settings"
          onPress={() => {
            Linking.openSettings().catch(() => undefined);
          }}
        />
      );
    } else if (status !== "granted") message = MSG.waiting;

    return (
      <View style={styles.root}>
        {showCamera ? (
          <Preview
            formats={formats}
            onBarcode={handleScan}
            onMountError={handleMountError}
            topInset={insets.top}
            bottomInset={insets.bottom}
          />
        ) : (
          <View style={styles.center}>
            {message ? <Text style={styles.message}>{message}</Text> : null}
            {action}
          </View>
        )}
        <View
          style={[
            styles.closeBar,
            { bottom: insets.bottom + 12, left: insets.left + 16 },
          ]}
        >
          <ActionButton title="Close" label="Close scanner" onPress={close} />
        </View>
      </View>
    );
  },
);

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
    backgroundColor: "rgba(0,0,0,0.6)",
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  closeBar: { position: "absolute" },
  torch: { position: "absolute", right: 16 },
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
  buttonText: { color: "#fff", fontSize: 16, fontWeight: "600" },
});
