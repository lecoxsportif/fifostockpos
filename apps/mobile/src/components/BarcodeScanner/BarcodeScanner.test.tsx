import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { createRef } from "react";
import { AppState, Linking } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { BarcodeScanner, type BarcodeScannerHandle } from "./BarcodeScanner";
import type { ScannerFormat } from "./normalise";
import {
  cameraProps,
  emitMountError,
  emitScan,
  getPermission,
  requestPermission,
  resetCameraMock,
  setPermission,
} from "./testing/camera-mock";

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock("expo-camera", () => require("./testing/camera-mock").expoCameraMock);

const VALID_EAN13 = { type: "ean13", data: "4006381333931" };
const BAD_EAN13 = { type: "ean13", data: "4006381333932" };
const OTHER_EAN13 = { type: "ean13", data: "5901234123457" };

const METRICS = {
  frame: { x: 0, y: 0, width: 360, height: 640 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};

let appStateHandler: ((s: string) => void) | undefined;

async function setup(
  props: Partial<{
    formats: ScannerFormat[];
    isActive: boolean;
  }> = {},
) {
  const onScan = jest.fn();
  const onClose = jest.fn();
  const ref = createRef<BarcodeScannerHandle>();
  const ui = (p: typeof props) => (
    <SafeAreaProvider initialMetrics={METRICS}>
      <BarcodeScanner
        ref={ref}
        formats={p.formats ?? ["ean-13"]}
        isActive={p.isActive}
        onScan={onScan}
        onClose={onClose}
      />
    </SafeAreaProvider>
  );
  const view = await render(ui(props));
  return {
    onScan,
    onClose,
    ref,
    rerender: async (p: typeof props) => {
      await view.rerender(ui(p));
    },
    unmount: async () => {
      await view.unmount();
    },
  };
}

const preview = () => screen.queryByTestId("camera-preview");
const appState = (s: string) => act(async () => appStateHandler?.(s));

beforeEach(() => {
  resetCameraMock();
  setPermission("granted");
  appStateHandler = undefined;
  jest.spyOn(AppState, "addEventListener").mockImplementation((_t, h) => {
    appStateHandler = h as (s: string) => void;
    return { remove: () => undefined };
  });
  jest.spyOn(Linking, "openSettings").mockResolvedValue(undefined);
});

afterEach(() => jest.restoreAllMocks());

describe("formats and result", () => {
  it("passes the mapped barcode types to the camera", async () => {
    await setup({ formats: ["code-128"] });
    expect(cameraProps()?.barcodeScannerSettings).toEqual({
      barcodeTypes: ["code128"],
    });
    expect(cameraProps()?.facing).toBe("back");
  });

  it("adds ean13 when upc-a is requested", async () => {
    await setup({ formats: ["upc-a"] });
    expect(
      [...(cameraProps()?.barcodeScannerSettings?.barcodeTypes ?? [])].sort(),
    ).toEqual(["ean13", "upc_a"]);
  });

  it("asks for all five", async () => {
    await setup({ formats: ["ean-13", "ean-8", "upc-a", "upc-e", "code-128"] });
    expect(
      [...(cameraProps()?.barcodeScannerSettings?.barcodeTypes ?? [])].sort(),
    ).toEqual(["code128", "ean13", "ean8", "upc_a", "upc_e"]);
  });

  it("delivers exactly { value, format }", async () => {
    const { onScan } = await setup();
    await act(async () =>
      emitScan([
        {
          ...VALID_EAN13,
          bounds: {},
          cornerPoints: [],
          extra: {},
        } as { type: string; data: string },
      ]),
    );
    expect(onScan).toHaveBeenCalledTimes(1);
    expect(onScan).toHaveBeenCalledWith({
      value: "4006381333931",
      format: "ean-13",
    });
  });

  it("ignores unsupported types and formats that were not requested", async () => {
    const { onScan } = await setup({ formats: ["ean-13"] });
    await act(async () =>
      emitScan([
        { type: "qr", data: "4006381333931" },
        { type: "code39", data: "ABC" },
        { type: "ean8", data: "96385074" },
      ]),
    );
    expect(onScan).not.toHaveBeenCalled();
  });

  it("ignores a bad check digit", async () => {
    const { onScan } = await setup();
    await act(async () => emitScan([BAD_EAN13]));
    expect(onScan).not.toHaveBeenCalled();
  });

  it("delivers a UPC-A that iOS reports as EAN-13 with a leading 0", async () => {
    const { onScan } = await setup({ formats: ["upc-a"] });
    await act(async () => emitScan([{ type: "ean13", data: "0036000291452" }]));
    expect(onScan).toHaveBeenCalledWith({
      value: "036000291452",
      format: "upc-a",
    });
  });

  it("skips invalid events and delivers the first valid one once", async () => {
    const { onScan } = await setup();
    await act(async () =>
      emitScan([{ type: "qr", data: "x" }, BAD_EAN13, VALID_EAN13]),
    );
    expect(onScan).toHaveBeenCalledTimes(1);
    expect(onScan).toHaveBeenCalledWith({
      value: "4006381333931",
      format: "ean-13",
    });
  });
});

describe("duplicate suppression", () => {
  it("latches until reset, for the same or a different code", async () => {
    const { onScan, ref } = await setup();
    await act(async () => emitScan([VALID_EAN13, VALID_EAN13]));
    expect(onScan).toHaveBeenCalledTimes(1);
    await act(async () => emitScan([OTHER_EAN13]));
    expect(onScan).toHaveBeenCalledTimes(1);
    await act(async () => ref.current?.reset());
    await act(async () => emitScan([VALID_EAN13]));
    expect(onScan).toHaveBeenCalledTimes(2);
  });

  it("latches synchronously for events in the same tick", async () => {
    const { onScan } = await setup();
    // No act() between events: no re-render can happen in between.
    emitScan([VALID_EAN13, OTHER_EAN13]);
    expect(onScan).toHaveBeenCalledTimes(1);
  });

  it("starts un-latched after a remount", async () => {
    const first = await setup();
    await act(async () => emitScan([VALID_EAN13]));
    await first.unmount();
    const second = await setup();
    await act(async () => emitScan([VALID_EAN13]));
    expect(second.onScan).toHaveBeenCalledTimes(1);
  });

  it("delivers nothing after Close or after unmount", async () => {
    const a = await setup();
    await fireEvent.press(screen.getByLabelText("Close scanner"));
    await act(async () => emitScan([VALID_EAN13]));
    expect(a.onScan).not.toHaveBeenCalled();
    await a.unmount();

    const b = await setup();
    await b.unmount();
    emitScan([VALID_EAN13]);
    expect(b.onScan).not.toHaveBeenCalled();
  });
});

describe("torch", () => {
  it("is off, toggles, and resets when the preview is remounted", async () => {
    const { rerender } = await setup();
    const torch = () => screen.getByRole("switch", { name: "Torch" });
    expect(screen.getByText("Torch off")).toBeTruthy();
    expect(cameraProps()?.enableTorch).toBe(false);
    expect(torch().props.accessibilityState).toEqual({ checked: false });

    await fireEvent.press(torch());
    expect(screen.getByText("Torch on")).toBeTruthy();
    expect(cameraProps()?.enableTorch).toBe(true);
    expect(torch().props.accessibilityState).toEqual({ checked: true });

    await fireEvent.press(torch());
    expect(cameraProps()?.enableTorch).toBe(false);

    await fireEvent.press(torch());
    await rerender({ isActive: false });
    await rerender({ isActive: true });
    expect(screen.getByText("Torch off")).toBeTruthy();
    expect(cameraProps()?.enableTorch).toBe(false);
  });

  it("resets after background then active", async () => {
    await setup();
    await fireEvent.press(screen.getByText("Torch off"));
    await appState("background");
    await appState("active");
    expect(screen.getByText("Torch off")).toBeTruthy();
  });
});

describe("permissions", () => {
  it("undetermined: waits and requests once", async () => {
    setPermission("undetermined");
    await setup();
    expect(screen.getByText("Waiting for camera access")).toBeTruthy();
    expect(preview()).toBeNull();
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Close scanner")).toBeTruthy();
  });

  it("null (not read yet): waits, no preview", async () => {
    setPermission(null);
    await setup();
    expect(screen.getByText("Waiting for camera access")).toBeTruthy();
    expect(preview()).toBeNull();
  });

  it("granted and denied make no request", async () => {
    await setup();
    expect(preview()).not.toBeNull();
    expect(requestPermission).not.toHaveBeenCalled();
    await screen.unmount();
    setPermission("denied");
    await setup();
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it("denied: message, settings button, close, no preview", async () => {
    setPermission("denied");
    const { onClose } = await setup();
    expect(
      screen.getByText(
        "Camera access is turned off. Allow camera access in Settings to scan barcodes.",
      ),
    ).toBeTruthy();
    expect(preview()).toBeNull();
    await fireEvent.press(screen.getByText("Open settings"));
    expect(Linking.openSettings).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByText("Close"));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledWith();
  });

  it("denied: a rejecting openSettings leaves the denied screen", async () => {
    setPermission("denied");
    (Linking.openSettings as jest.Mock).mockRejectedValue(new Error("no"));
    await setup();
    await act(
      async () => await fireEvent.press(screen.getByText("Open settings")),
    );
    expect(screen.getByText("Open settings")).toBeTruthy();
    expect(preview()).toBeNull();
  });

  it("back from Settings with permission granted shows the preview", async () => {
    setPermission("denied");
    await setup();
    setPermission("granted");
    expect(preview()).toBeNull();
    await act(async () => appStateHandler?.("active"));
    expect(getPermission).toHaveBeenCalledTimes(1);
    expect(preview()).not.toBeNull();
  });

  it("back from Settings still denied keeps the denied screen", async () => {
    setPermission("denied");
    await setup();
    await act(async () => appStateHandler?.("active"));
    expect(preview()).toBeNull();
    expect(screen.getByText("Open settings")).toBeTruthy();
  });

  it("unmounting during a pending request is silent", async () => {
    setPermission("undetermined");
    let resolve: (v: unknown) => void = () => undefined;
    requestPermission.mockImplementationOnce(
      () => new Promise((r) => (resolve = r)) as never,
    );
    const err = jest
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const { unmount, onScan } = await setup();
    await unmount();
    await act(async () => resolve({ status: "granted", granted: true }));
    expect(err).not.toHaveBeenCalled();
    expect(onScan).not.toHaveBeenCalled();
  });
});

describe("camera lifecycle", () => {
  it("unmounts the camera in background and when isActive is false", async () => {
    const { rerender } = await setup();
    expect(preview()).not.toBeNull();
    await appState("background");
    expect(preview()).toBeNull();
    await appState("active");
    expect(preview()).not.toBeNull();
    await rerender({ isActive: false });
    expect(preview()).toBeNull();
  });

  it("delivers nothing and does not latch while the camera is not rendered", async () => {
    const { onScan, rerender } = await setup();
    await rerender({ isActive: false });
    await act(async () => emitScan([VALID_EAN13]));
    expect(onScan).not.toHaveBeenCalled();
    await rerender({ isActive: true });
    await act(async () => emitScan([VALID_EAN13]));
    expect(onScan).toHaveBeenCalledTimes(1);
  });

  it("shows the hint while scanning", async () => {
    await setup();
    expect(screen.getByText("Point the camera at a barcode")).toBeTruthy();
  });

  it("mount error: message, Close, no crash, no scan", async () => {
    const { onScan, onClose } = await setup();
    await act(async () => emitMountError("boom"));
    expect(
      screen.getByText("The camera could not start. Close and try again."),
    ).toBeTruthy();
    expect(preview()).toBeNull();
    await act(async () => emitScan([VALID_EAN13]));
    expect(onScan).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText("Close"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("close and empty formats", () => {
  it("Close is present in the preview, calls onClose once, never onScan", async () => {
    const { onClose, onScan } = await setup();
    const close = screen.getByRole("button", { name: "Close scanner" });
    expect(screen.getByText("Close")).toBeTruthy();
    await fireEvent.press(close);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledWith();
    expect(onScan).not.toHaveBeenCalled();
  });

  it("formats=[] shows a message with Close and never renders the camera", async () => {
    const { onClose } = await setup({ formats: [] });
    expect(screen.getByText("No barcode formats selected")).toBeTruthy();
    expect(preview()).toBeNull();
    await fireEvent.press(screen.getByText("Close"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
