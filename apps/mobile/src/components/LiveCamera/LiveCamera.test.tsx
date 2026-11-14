import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { AppState, Linking } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { LiveCamera } from "./LiveCamera";
import {
  CAMERA_QUALITY,
  GPS_TIMEOUT_MS,
  MAX_BYTES,
  PHOTO_DIR_NAME,
} from "./constants";
import { deletePhotoFile, photoFileExists } from "./index";
import {
  cameraProps,
  emitMountError,
  fireCameraReady,
  getPermission,
  isCameraMounted,
  pictureDeferred,
  pictureRejects,
  pictureResolvesUndefined,
  pictureResolvesWithoutUri,
  requestPermission,
  resetCameraMock,
  setPermission,
  setPictureSize,
  takePictureAsync,
} from "./testing/camera-mock";
import { CACHE_URI, DOCUMENT_URI, memfs } from "./testing/files-mock";
import {
  getCurrentPositionAsync,
  getForegroundPermissionsAsync,
  getLastKnownPositionAsync,
  position,
  requestBackgroundPermissionsAsync,
  requestForegroundPermissionsAsync,
  resetLocationMock,
  setLocationStatus,
} from "./testing/location-mock";
import {
  manipulatorAttempts,
  resetManipulatorMock,
  setAttemptSizes,
} from "./testing/manipulator-mock";

/* eslint-disable @typescript-eslint/no-require-imports */
jest.mock("expo-camera", () => require("./testing/camera-mock").expoCameraMock);
jest.mock(
  "expo-location",
  () => require("./testing/location-mock").expoLocationMock,
);
jest.mock(
  "expo-file-system",
  () => require("./testing/files-mock").expoFileSystemMock,
);
jest.mock(
  "expo-image-manipulator",
  () => require("./testing/manipulator-mock").expoManipulatorMock,
);
/* eslint-enable @typescript-eslint/no-require-imports */

const METRICS = {
  frame: { x: 0, y: 0, width: 360, height: 640 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};
const PATH_RE =
  /^file:\/\/.+\/purchase-photos\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.jpg$/;
const FORBIDDEN = /gallery|library|browse|choose|import|upload|album/i;

let appStateHandler: ((s: string) => void) | undefined;
let consoleError: jest.SpyInstance;

async function setup(props: { isActive?: boolean } = {}) {
  const onAccept = jest.fn();
  const onCancel = jest.fn();
  const ui = (p: { isActive?: boolean }) => (
    <SafeAreaProvider initialMetrics={METRICS}>
      <LiveCamera
        onAccept={onAccept}
        onCancel={onCancel}
        isActive={p.isActive}
      />
    </SafeAreaProvider>
  );
  const view = await render(ui(props));
  return {
    onAccept,
    onCancel,
    rerender: async (p: { isActive?: boolean }) => {
      await view.rerender(ui(p));
    },
    unmount: async () => {
      await view.unmount();
    },
  };
}

/** Lets the capture pipeline (only microtasks with the mocks) finish. */
const settle = () =>
  act(async () => {
    for (let i = 0; i < 30; i++) await Promise.resolve();
  });
const ready = () => act(async () => fireCameraReady());
const names = () =>
  screen.getAllByRole("button").map((b) => b.props.accessibilityLabel);
const press = (name: string) =>
  fireEvent.press(screen.getByRole("button", { name }));
const photoFiles = () => memfs.listIn(`${DOCUMENT_URI}${PHOTO_DIR_NAME}/`);
const appState = (s: string) => act(async () => appStateHandler?.(s));

async function toReview(env: Awaited<ReturnType<typeof setup>>) {
  await ready();
  await press("Take photo");
  await settle();
  expect(screen.getByLabelText("Photo preview")).toBeTruthy();
  return env;
}

beforeEach(() => {
  resetCameraMock();
  resetLocationMock();
  resetManipulatorMock();
  memfs.reset();
  setPermission("granted");
  appStateHandler = undefined;
  consoleError = jest.spyOn(console, "error");
  jest.spyOn(AppState, "addEventListener").mockImplementation((_t, h) => {
    appStateHandler = h as (s: string) => void;
    return { remove: () => undefined };
  });
  jest.spyOn(Linking, "openSettings").mockResolvedValue(undefined);
});

afterEach(() => {
  expect(consoleError).not.toHaveBeenCalled();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe("A. live only: the buttons in every state", () => {
  const assertNoForbiddenText = () => {
    expect(screen.queryByText(FORBIDDEN)).toBeNull();
    for (const b of screen.getAllByRole("button"))
      expect(b.props.accessibilityLabel).not.toMatch(FORBIDDEN);
  };

  it("waiting", async () => {
    setPermission(null);
    await setup();
    expect(names()).toEqual(["Cancel"]);
    assertNoForbiddenText();
  });

  it("denied", async () => {
    setPermission("denied");
    await setup();
    expect(names()).toEqual(["Open settings", "Cancel"]);
    assertNoForbiddenText();
  });

  it("preview", async () => {
    await setup();
    expect(names()).toEqual(["Take photo", "Cancel"]);
    assertNoForbiddenText();
  });

  it("saving: Cancel and a disabled Take photo", async () => {
    await setup();
    await ready();
    const gate = pictureDeferred();
    await press("Take photo");
    expect(names().sort()).toEqual(["Cancel", "Take photo"]);
    expect(screen.getByRole("button", { name: "Take photo" })).toBeDisabled();
    assertNoForbiddenText();
    await act(async () => gate.release());
    await settle();
  });

  it("review", async () => {
    await toReview(await setup());
    expect(names()).toEqual(["Retake", "Use photo", "Cancel"]);
    assertNoForbiddenText();
  });

  it("error", async () => {
    pictureRejects();
    await setup();
    await ready();
    await press("Take photo");
    await settle();
    expect(names()).toEqual(["Try again", "Cancel"]);
    assertNoForbiddenText();
  });

  it("mount error shows only Cancel", async () => {
    await setup();
    await act(async () => emitMountError("boom"));
    expect(
      screen.getByText("The camera could not start. Cancel and try again."),
    ).toBeTruthy();
    expect(names()).toEqual(["Cancel"]);
    expect(isCameraMounted()).toBe(false);
  });

  it("renders CameraView facing back, picture mode, flash off, with no extra controls", async () => {
    await setup();
    expect(cameraProps()).toMatchObject({
      facing: "back",
      mode: "picture",
      flash: "off",
    });
    expect(cameraProps()).not.toHaveProperty("enableTorch");
    expect(cameraProps()).not.toHaveProperty("zoom");
  });
});

describe("B. result and capture time", () => {
  it("returns exactly { path, capturedAt, gps, gpsMissing } with T0 as capturedAt", async () => {
    jest.useFakeTimers({ now: new Date("2026-11-14T10:00:00.000Z") });
    const env = await setup();
    await ready();
    const gate = pictureDeferred();
    await press("Take photo");
    jest.setSystemTime(new Date("2026-11-14T10:00:03.000Z"));
    await act(async () => gate.release());
    await settle();
    await press("Use photo");
    expect(env.onAccept).toHaveBeenCalledTimes(1);
    const result = env.onAccept.mock.calls[0][0];
    expect(result).toEqual({
      path: expect.stringMatching(PATH_RE),
      capturedAt: "2026-11-14T10:00:00.000Z",
      gps: { latitude: 5.6037, longitude: -0.187 },
      gpsMissing: false,
    });
    expect(Object.keys(result).sort()).toEqual(
      ["capturedAt", "gps", "gpsMissing", "path"].sort(),
    );
    expect(result.path.startsWith(`${DOCUMENT_URI}${PHOTO_DIR_NAME}/`)).toBe(
      true,
    );
    expect(result.path).not.toContain(CACHE_URI);
  });

  it.each([
    ["both present", position(5.6, -0.2), { latitude: 5.6, longitude: -0.2 }],
    ["latitude NaN", position(NaN, -0.2), null],
    ["longitude NaN", position(5.6, NaN), null],
    ["both NaN", position(NaN, NaN), null],
    ["latitude missing", position(undefined, -0.2), null],
    ["longitude missing", position(5.6, undefined), null],
    ["both missing", position(undefined, undefined), null],
  ])(
    "gps is both values or null, gpsMissing mirrors it: %s",
    async (_n, fix, gps) => {
      getCurrentPositionAsync.mockResolvedValue(fix);
      const env = await toReview(await setup());
      await press("Use photo");
      expect(env.onAccept.mock.calls[0][0]).toMatchObject({
        gps,
        gpsMissing: gps === null,
      });
    },
  );

  it("calls onAccept once, only on Use photo, and never deletes the file afterwards", async () => {
    const env = await toReview(await setup());
    expect(env.onAccept).not.toHaveBeenCalled();
    await press("Use photo");
    const { path } = env.onAccept.mock.calls[0][0];
    await env.unmount();
    expect(env.onAccept).toHaveBeenCalledTimes(1);
    expect(memfs.has(path)).toBe(true);
    expect(photoFiles()).toEqual([path]);
  });
});

describe("C. capture options and the saving state", () => {
  it("keeps Take photo disabled until the camera is ready, then captures with exactly the options", async () => {
    await setup();
    expect(screen.getByRole("button", { name: "Take photo" })).toBeDisabled();
    await press("Take photo");
    expect(takePictureAsync).not.toHaveBeenCalled();
    await ready();
    expect(screen.getByRole("button", { name: "Take photo" })).toBeEnabled();
    await press("Take photo");
    expect(takePictureAsync).toHaveBeenCalledTimes(1);
    expect(takePictureAsync).toHaveBeenCalledWith({
      quality: CAMERA_QUALITY,
      skipProcessing: false,
      exif: false,
      base64: false,
    });
    await settle();
  });

  it("shows Saving photo... and ignores a second press, also in the same tick", async () => {
    await setup();
    await ready();
    const gate = pictureDeferred();
    const shutter = screen.getByRole("button", { name: "Take photo" });
    const click = () => shutter.props.onClick({ currentTarget: 1, target: 1 });
    await act(async () => {
      // two presses before React re-renders: only the ref latch can stop the second
      click();
      click();
    });
    expect(screen.getByText("Saving photo...")).toBeTruthy();
    await press("Take photo");
    expect(takePictureAsync).toHaveBeenCalledTimes(1);
    await act(async () => gate.release());
    await settle();
    expect(takePictureAsync).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["rejects", pictureRejects],
    ["resolves undefined", pictureResolvesUndefined],
    ["resolves without a uri", pictureResolvesWithoutUri],
  ])(
    "shows the error and leaves nothing behind when takePictureAsync %s",
    async (_n, arrange) => {
      arrange();
      const env = await setup();
      await ready();
      await press("Take photo");
      await settle();
      expect(
        screen.getByText("The photo could not be saved. Try again."),
      ).toBeTruthy();
      expect(memfs.list()).toEqual([]);
      expect(env.onAccept).not.toHaveBeenCalled();
    },
  );

  it("Try again returns to the live preview", async () => {
    pictureRejects();
    await setup();
    await ready();
    await press("Take photo");
    await settle();
    await press("Try again");
    expect(isCameraMounted()).toBe(true);
    expect(
      screen.getByText("Take a clear photo of the items you bought"),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Take photo" })).toBeDisabled();
  });

  it("deletes the file that results when Cancel is pressed while saving, and reports nothing late", async () => {
    const env = await setup();
    await ready();
    const gate = pictureDeferred();
    await press("Take photo");
    await press("Cancel");
    expect(env.onCancel).toHaveBeenCalledTimes(1);
    await act(async () => gate.release());
    await settle();
    expect(memfs.list()).toEqual([]);
    expect(env.onAccept).not.toHaveBeenCalled();
    expect(env.onCancel).toHaveBeenCalledTimes(1);
  });

  it("deletes the file and sets no state when unmounted while saving", async () => {
    const env = await setup();
    await ready();
    const gate = pictureDeferred();
    await press("Take photo");
    await env.unmount();
    await act(async () => gate.release());
    await settle();
    expect(memfs.list()).toEqual([]);
    expect(env.onAccept).not.toHaveBeenCalled();
    expect(env.onCancel).not.toHaveBeenCalled();
  });
});

describe("D. resize and compression through the screen", () => {
  it("accepts the first step and leaves exactly one file, the returned path", async () => {
    setAttemptSizes([400000]);
    const env = await toReview(await setup());
    expect(manipulatorAttempts()).toHaveLength(1);
    await press("Use photo");
    const { path } = env.onAccept.mock.calls[0][0];
    expect(memfs.list()).toEqual([path]);
    expect(memfs.sizeOf(path)).toBeLessThanOrEqual(MAX_BYTES);
  });

  it("uses the dimensions takePictureAsync returned", async () => {
    setPictureSize(3000, 4000);
    await toReview(await setup());
    expect(manipulatorAttempts()[0]!.actions).toEqual([{ height: 1600 }]);
  });

  it("when every step is too large it shows the error and leaves no file anywhere", async () => {
    setAttemptSizes(Array(9).fill(MAX_BYTES + 1));
    const env = await setup();
    await ready();
    await press("Take photo");
    await settle();
    expect(manipulatorAttempts()).toHaveLength(9);
    expect(
      screen.getByText("The photo could not be saved. Try again."),
    ).toBeTruthy();
    expect(memfs.list()).toEqual([]);
    expect(env.onAccept).not.toHaveBeenCalled();
  });

  it("deletes the raw camera file on success", async () => {
    await toReview(await setup());
    expect(memfs.listIn(CACHE_URI)).toEqual([]);
  });
});

describe("E. storage, retake, cancel, restart", () => {
  it("Retake deletes the discarded file, shows the preview with Take photo disabled, and the next photo has another name", async () => {
    await toReview(await setup());
    const first = photoFiles()[0]!;
    await press("Retake");
    expect(memfs.has(first)).toBe(false);
    expect(isCameraMounted()).toBe(true);
    expect(screen.getByRole("button", { name: "Take photo" })).toBeDisabled();
    await ready();
    await press("Take photo");
    await settle();
    const second = photoFiles();
    expect(second).toHaveLength(1);
    expect(second[0]).not.toBe(first);
  });

  it("Retake still shows the preview when the delete fails", async () => {
    await toReview(await setup());
    memfs.setFailDelete(true);
    await press("Retake");
    expect(isCameraMounted()).toBe(true);
  });

  it("Cancel on the review screen deletes the file, then calls onCancel once", async () => {
    const env = await toReview(await setup());
    await press("Cancel");
    expect(photoFiles()).toEqual([]);
    expect(env.onCancel).toHaveBeenCalledTimes(1);
    expect(env.onCancel).toHaveBeenCalledWith();
    expect(env.onAccept).not.toHaveBeenCalled();
  });

  it("a delete failure never blocks onCancel", async () => {
    const env = await toReview(await setup());
    memfs.setFailDelete(true);
    await press("Cancel");
    expect(env.onCancel).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["waiting", () => setPermission(null)],
    ["denied", () => setPermission("denied")],
    ["preview", () => undefined],
  ])(
    "Cancel on the %s screen calls onCancel once with no arguments",
    async (_n, arrange) => {
      arrange();
      const env = await setup();
      await press("Cancel");
      expect(env.onCancel).toHaveBeenCalledTimes(1);
      expect(env.onCancel).toHaveBeenCalledWith();
    },
  );

  it("unmounting on the review screen deletes the file and calls neither callback", async () => {
    const env = await toReview(await setup());
    await env.unmount();
    expect(photoFiles()).toEqual([]);
    expect(env.onAccept).not.toHaveBeenCalled();
    expect(env.onCancel).not.toHaveBeenCalled();
  });

  it("an accepted photo survives a restart, until deletePhotoFile", async () => {
    const env = await toReview(await setup());
    await press("Use photo");
    const { path } = env.onAccept.mock.calls[0][0];
    await env.unmount();
    expect(photoFileExists(path)).toBe(true);
    deletePhotoFile(path);
    expect(photoFileExists(path)).toBe(false);
    expect(photoFileExists(path)).toBe(false);
  });

  it("shows the review image with its label and the file URI", async () => {
    await toReview(await setup());
    const image = screen.getByRole("image", { name: "Photo preview" });
    expect(image.props.source).toEqual({ uri: photoFiles()[0] });
    expect(isCameraMounted()).toBe(false);
  });
});

describe("F. GPS", () => {
  it("asks for foreground location once when the preview first shows, not again after a retake", async () => {
    setLocationStatus("undetermined");
    await setup();
    await settle();
    expect(requestForegroundPermissionsAsync).toHaveBeenCalledTimes(1);
    await ready();
    await press("Take photo");
    await settle();
    await press("Retake");
    await settle();
    expect(requestForegroundPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(requestBackgroundPermissionsAsync).not.toHaveBeenCalled();
  });

  it.each(["granted", "denied"] as const)(
    "does not ask when the status is %s",
    async (s) => {
      setLocationStatus(s);
      await setup();
      await settle();
      expect(requestForegroundPermissionsAsync).not.toHaveBeenCalled();
    },
  );

  it("does not wait for the location prompt: Take photo is enabled when the camera is ready", async () => {
    setLocationStatus("undetermined");
    requestForegroundPermissionsAsync.mockReturnValue(
      new Promise(() => undefined),
    );
    await setup();
    await ready();
    expect(screen.getByRole("button", { name: "Take photo" })).toBeEnabled();
  });

  it.each(["denied", "undetermined"] as const)(
    "with permission %s makes no position call and reports gpsMissing",
    async (s) => {
      setLocationStatus(s);
      requestForegroundPermissionsAsync.mockResolvedValue({
        status: s,
      } as never);
      const env = await toReview(await setup());
      expect(getForegroundPermissionsAsync).toHaveBeenCalled();
      expect(getCurrentPositionAsync).not.toHaveBeenCalled();
      expect(getLastKnownPositionAsync).not.toHaveBeenCalled();
      expect(
        screen.getByText(
          "Location not available. You can still use this photo.",
        ),
      ).toBeTruthy();
      await press("Use photo");
      expect(env.onAccept.mock.calls[0][0]).toMatchObject({
        gps: null,
        gpsMissing: true,
      });
    },
  );

  it("shows Location saved when there is a fix", async () => {
    await toReview(await setup());
    expect(screen.getByText("Location saved")).toBeTruthy();
  });

  it("uses a last-known fix when the fresh one fails", async () => {
    getCurrentPositionAsync.mockRejectedValue(new Error("off"));
    getLastKnownPositionAsync.mockResolvedValue(position(7, 8));
    const env = await toReview(await setup());
    await press("Use photo");
    expect(env.onAccept.mock.calls[0][0]).toMatchObject({
      gps: { latitude: 7, longitude: 8 },
      gpsMissing: false,
    });
  });

  it("any location exception still returns the photo with gpsMissing", async () => {
    getForegroundPermissionsAsync.mockRejectedValue(new Error("no provider"));
    const env = await toReview(await setup());
    await press("Use photo");
    expect(env.onAccept.mock.calls[0][0]).toMatchObject({
      gps: null,
      gpsMissing: true,
    });
  });

  it("with a fix that never arrives, the photo is returned after the timeout and no timer is left", async () => {
    jest.useFakeTimers();
    getCurrentPositionAsync.mockReturnValue(new Promise(() => undefined));
    const env = await setup();
    await ready();
    await press("Take photo");
    await settle();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(GPS_TIMEOUT_MS);
    });
    await settle();
    expect(getLastKnownPositionAsync).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Photo preview")).toBeTruthy();
    await press("Use photo");
    expect(env.onAccept.mock.calls[0][0]).toMatchObject({
      gps: null,
      gpsMissing: true,
    });
  });

  it("cancel and unmount stop the GPS wait: no fallback call fires later (the timer itself is checked in location.test.ts)", async () => {
    jest.useFakeTimers();
    getCurrentPositionAsync.mockReturnValue(new Promise(() => undefined));
    await setup();
    await ready();
    await press("Take photo");
    await settle();
    await press("Cancel");
    const second = await setup();
    await ready();
    await press("Take photo");
    await settle();
    await second.unmount();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(GPS_TIMEOUT_MS * 2);
    });
    expect(getLastKnownPositionAsync).not.toHaveBeenCalled();
  });

  it("makes no network check before asking for a position", async () => {
    const fetchSpy = jest.fn();
    (globalThis as { fetch?: unknown }).fetch = fetchSpy;
    await toReview(await setup());
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("G. camera permission and lifecycle", () => {
  it.each([null, "undetermined"] as const)(
    "shows Waiting for camera access for %s, no preview",
    async (s) => {
      setPermission(s);
      await setup();
      expect(screen.getByText("Waiting for camera access")).toBeTruthy();
      expect(isCameraMounted()).toBe(false);
    },
  );

  it("requests camera permission once on mount when undetermined, never otherwise", async () => {
    setPermission("undetermined");
    const env = await setup();
    await env.rerender({});
    expect(requestPermission).toHaveBeenCalledTimes(1);
    await env.unmount();
    resetCameraMock();
    for (const s of ["granted", "denied"] as const) {
      setPermission(s);
      const e = await setup();
      await e.unmount();
    }
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it("denied: message, Open settings once per press, no automatic request, a rejection is harmless", async () => {
    setPermission("denied");
    await setup();
    expect(
      screen.getByText(
        "Camera access is turned off. Allow camera access in Settings to take purchase photos.",
      ),
    ).toBeTruthy();
    expect(isCameraMounted()).toBe(false);
    await press("Open settings");
    expect(Linking.openSettings).toHaveBeenCalledTimes(1);
    await press("Open settings");
    expect(Linking.openSettings).toHaveBeenCalledTimes(2);
    jest.spyOn(Linking, "openSettings").mockRejectedValue(new Error("no"));
    await press("Open settings");
    await settle();
    expect(screen.getByRole("button", { name: "Open settings" })).toBeTruthy();
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it("returning from Settings re-reads the permission: granted shows the preview, still denied keeps the screen", async () => {
    setPermission("denied");
    await setup();
    await appState("active");
    expect(getPermission).toHaveBeenCalledTimes(1);
    expect(isCameraMounted()).toBe(false);
    setPermission("granted");
    await appState("active");
    expect(isCameraMounted()).toBe(true);
  });

  it("unmounts the camera while the app is in the background or isActive is false", async () => {
    const env = await setup();
    expect(isCameraMounted()).toBe(true);
    await appState("background");
    expect(isCameraMounted()).toBe(false);
    await appState("active");
    expect(isCameraMounted()).toBe(true);
    await env.rerender({ isActive: false });
    expect(isCameraMounted()).toBe(false);
    await env.rerender({ isActive: true });
    expect(isCameraMounted()).toBe(true);
  });

  it("unmounting while a permission request is pending sets no state and calls nothing", async () => {
    setPermission("undetermined");
    let resolve!: () => void;
    requestPermission.mockReturnValue(
      new Promise((r) => {
        resolve = () => r(null as never);
      }),
    );
    const env = await setup();
    await env.unmount();
    await act(async () => resolve());
    expect(env.onAccept).not.toHaveBeenCalled();
    expect(env.onCancel).not.toHaveBeenCalled();
  });
});

describe("H. layout, text, a11y", () => {
  it("shows the exact texts and labels the buttons as buttons", async () => {
    await setup();
    expect(
      screen.getByText("Take a clear photo of the items you bought"),
    ).toBeTruthy();
    for (const b of screen.getAllByRole("button"))
      expect(b.props.accessibilityLabel).toBeTruthy();
  });

  it("touch targets are at least 48 dp and the shutter at least 72 dp", async () => {
    await setup();
    const flat = (name: string) => {
      const style = screen.getByRole("button", { name }).props.style;
      return Object.assign({}, ...[style].flat(5).filter(Boolean));
    };
    expect(flat("Cancel").minHeight).toBeGreaterThanOrEqual(48);
    expect(flat("Cancel").minWidth).toBeGreaterThanOrEqual(48);
    expect(flat("Take photo").minHeight).toBeGreaterThanOrEqual(72);
    expect(flat("Take photo").minWidth).toBeGreaterThanOrEqual(72);
  });
});
