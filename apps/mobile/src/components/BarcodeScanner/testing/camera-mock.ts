/**
 * Hand-written replacement for `expo-camera`. Use in a test file with:
 *   jest.mock("expo-camera", () => require("./testing/camera-mock").expoCameraMock);
 * The permission hook does NOT re-read the status by itself: `setPermission` only changes what the
 * next `getPermission()` (or a fresh mount) returns, like the real hook.
 */
/* eslint-disable @typescript-eslint/no-require-imports */

export type MockStatus = "granted" | "denied" | "undetermined";

type CameraProps = {
  barcodeScannerSettings?: { barcodeTypes: string[] };
  enableTorch?: boolean;
  facing?: string;
  onMountError?: (event: { message: string }) => void;
  onBarcodeScanned?: (event: { type: string; data: string }) => void;
};

let current: MockStatus | null = null;
let setHookState: ((s: unknown) => void) | null = null;
/** Props of the most recent CameraView render; kept after unmount so tests can fire late events. */
let lastProps: CameraProps | null = null;
let mountedCount = 0;

const toPermission = (s: MockStatus | null) =>
  s === null
    ? null
    : {
        status: s,
        granted: s === "granted",
        canAskAgain: s !== "denied",
        expires: "never",
      };

export const requestPermission = jest.fn(async () => toPermission(current));
export const getPermission = jest.fn(async () => {
  const next = toPermission(current);
  setHookState?.(next);
  return next;
});

export function setPermission(s: MockStatus | null) {
  current = s;
}

export function emitScan(events: { type: string; data: string }[]) {
  for (const e of events) lastProps?.onBarcodeScanned?.(e);
}

export function emitMountError(message: string) {
  lastProps?.onMountError?.({ message });
}

export const cameraProps = () => lastProps;
export const isCameraMounted = () => mountedCount > 0;

export function resetCameraMock() {
  current = null;
  setHookState = null;
  lastProps = null;
  mountedCount = 0;
  requestPermission.mockClear();
  getPermission.mockClear();
}

function CameraView(props: CameraProps) {
  const React = require("react");
  const { View } = require("react-native");
  lastProps = props;
  React.useEffect(() => {
    mountedCount++;
    return () => {
      mountedCount--;
    };
  }, []);
  return React.createElement(View, { testID: "camera-preview" });
}

function useCameraPermissions() {
  const React = require("react");
  const [state, setState] = React.useState(() => toPermission(current));
  setHookState = setState;
  return [state, requestPermission, getPermission];
}

export const expoCameraMock = { CameraView, useCameraPermissions };
