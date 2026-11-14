/**
 * Hand-written replacement for `expo-camera`. Use in a test file with:
 *   jest.mock("expo-camera", () => require("./testing/camera-mock").expoCameraMock);
 * The permission hook does NOT re-read the status by itself: `setPermission` only changes what the
 * next `getPermission()` (or a fresh mount) returns, like the real hook.
 * `CameraView` is a forwardRef host component exposing `takePictureAsync`; by default that writes a
 * raw file into the in-memory cache folder and resolves `{ uri, width, height }`.
 */
/* eslint-disable @typescript-eslint/no-require-imports */

export type MockStatus = "granted" | "denied" | "undetermined";

type CameraProps = {
  facing?: string;
  mode?: string;
  flash?: string;
  onCameraReady?: () => void;
  onMountError?: (event: { message: string }) => void;
  [key: string]: unknown;
};

type Picture = { uri: string; width: number; height: number } | undefined;

let current: MockStatus | null = null;
let setHookState: ((s: unknown) => void) | null = null;
let lastProps: CameraProps | null = null;
let mountedCount = 0;
let pictureCounter = 0;
let size = { width: 4000, height: 3000 };
let behaviour: (() => Promise<Picture>) | null = null;

const toPermission = (s: MockStatus | null) =>
  s === null
    ? null
    : {
        status: s,
        granted: s === "granted",
        canAskAgain: s !== "denied",
        expires: "never",
      };

const defaultRequest = async () => toPermission(current);
export const requestPermission = jest.fn(defaultRequest);
export const getPermission = jest.fn(async () => {
  const next = toPermission(current);
  setHookState?.(next);
  return next;
});

export function setPermission(s: MockStatus | null) {
  current = s;
}

function defaultPicture(): Picture {
  const { memfs, CACHE_URI } = require("./files-mock");
  const uri = `${CACHE_URI}Camera/raw-${++pictureCounter}.jpg`;
  memfs.add(uri, 3_000_000);
  return { uri, ...size };
}

export const takePictureAsync = jest.fn(async (): Promise<Picture> => {
  if (behaviour) return behaviour();
  return defaultPicture();
});

/** Size reported by the next pictures. */
export function setPictureSize(width: number, height: number) {
  size = { width, height };
}
export function pictureResolvesUndefined() {
  behaviour = async () => undefined;
}
export function pictureResolvesWithoutUri() {
  behaviour = async () => ({ width: 10, height: 10 }) as never;
}
export function pictureRejects() {
  behaviour = async () => {
    throw new Error("camera failed");
  };
}
/** The next pictures resolve only after `release()` is called. */
export function pictureDeferred() {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => (release = r));
  behaviour = async () => {
    await gate;
    return defaultPicture();
  };
  return { release };
}

export function fireCameraReady() {
  lastProps?.onCameraReady?.();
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
  pictureCounter = 0;
  size = { width: 4000, height: 3000 };
  behaviour = null;
  requestPermission.mockReset().mockImplementation(defaultRequest);
  getPermission.mockClear();
  takePictureAsync.mockClear();
}

type Ref = { current: unknown } | ((value: unknown) => void) | null;

function CameraViewImpl(props: CameraProps, ref: Ref) {
  const React = require("react");
  const { View } = require("react-native");
  lastProps = props;
  React.useImperativeHandle(ref, () => ({ takePictureAsync }));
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

const CameraView = require("react").forwardRef(CameraViewImpl);

export const expoCameraMock = { CameraView, useCameraPermissions };
