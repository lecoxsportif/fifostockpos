import {
  GPS_TIMEOUT_MS,
  LAST_KNOWN_MAX_ACCURACY_M,
  LAST_KNOWN_MAX_AGE_MS,
} from "./constants";
import {
  isValidCoordinates,
  requestLocationPermissionIfUndetermined,
  startGpsRead,
} from "./location";
import {
  Accuracy,
  getCurrentPositionAsync,
  getForegroundPermissionsAsync,
  getLastKnownPositionAsync,
  position,
  requestBackgroundPermissionsAsync,
  requestForegroundPermissionsAsync,
  resetLocationMock,
  setLocationStatus,
} from "./testing/location-mock";

jest.mock(
  "expo-location",
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  () => require("./testing/location-mock").expoLocationMock,
);

describe("isValidCoordinates", () => {
  it.each([
    [5.6037, -0.187],
    [0, 0],
    [90, 180],
    [-90, -180],
  ])("accepts (%p, %p)", (lat, lng) => {
    expect(isValidCoordinates(lat, lng)).toBe(true);
  });

  it.each([
    [90.0001, 0],
    [-90.0001, 0],
    [0, 180.0001],
    [0, -180.0001],
    [NaN, 0],
    [0, NaN],
    [Infinity, 0],
    [undefined, 0],
    ["5.6", 0],
  ])("rejects (%p, %p)", (lat, lng) => {
    expect(isValidCoordinates(lat, lng)).toBe(false);
  });
});

describe("startGpsRead", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    resetLocationMock();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it("returns the fresh fix unrounded with Balanced accuracy and skips last-known", async () => {
    getCurrentPositionAsync.mockResolvedValue(
      position(5.603712345, -0.18700001),
    );
    const read = startGpsRead();
    await expect(read.promise).resolves.toEqual({
      latitude: 5.603712345,
      longitude: -0.18700001,
    });
    expect(getCurrentPositionAsync).toHaveBeenCalledWith({
      accuracy: Accuracy.Balanced,
    });
    expect(getLastKnownPositionAsync).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  it("treats (0, 0) as a real position", async () => {
    getCurrentPositionAsync.mockResolvedValue(position(0, 0));
    await expect(startGpsRead().promise).resolves.toEqual({
      latitude: 0,
      longitude: 0,
    });
  });

  it.each(["denied", "undetermined"] as const)(
    "makes no position call when the permission is %s",
    async (status) => {
      setLocationStatus(status);
      await expect(startGpsRead().promise).resolves.toBeNull();
      expect(getCurrentPositionAsync).not.toHaveBeenCalled();
      expect(getLastKnownPositionAsync).not.toHaveBeenCalled();
    },
  );

  it("uses a fix that arrives at 4999 ms", async () => {
    getCurrentPositionAsync.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve(position(1, 2)), GPS_TIMEOUT_MS - 1),
        ),
    );
    const read = startGpsRead();
    await jest.advanceTimersByTimeAsync(GPS_TIMEOUT_MS - 1);
    await expect(read.promise).resolves.toEqual({ latitude: 1, longitude: 2 });
    expect(getLastKnownPositionAsync).not.toHaveBeenCalled();
  });

  it("ignores a fix that arrives after the timeout and falls back to last-known", async () => {
    getCurrentPositionAsync.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve(position(1, 2)), GPS_TIMEOUT_MS + 1),
        ),
    );
    getLastKnownPositionAsync.mockResolvedValue(position(7, 8));
    const read = startGpsRead();
    await jest.advanceTimersByTimeAsync(GPS_TIMEOUT_MS);
    await expect(read.promise).resolves.toEqual({ latitude: 7, longitude: 8 });
    await jest.advanceTimersByTimeAsync(10);
    expect(getLastKnownPositionAsync).toHaveBeenCalledTimes(1);
    expect(getLastKnownPositionAsync).toHaveBeenCalledWith({
      maxAge: LAST_KNOWN_MAX_AGE_MS,
      requiredAccuracy: LAST_KNOWN_MAX_ACCURACY_M,
    });
  });

  it("falls back once when the fresh fix rejects, and gives null when last-known is null", async () => {
    getCurrentPositionAsync.mockRejectedValue(new Error("services off"));
    const read = startGpsRead();
    await expect(read.promise).resolves.toBeNull();
    expect(getLastKnownPositionAsync).toHaveBeenCalledTimes(1);
  });

  it("falls back when the fresh position is invalid, and rejects an invalid last-known one too", async () => {
    getCurrentPositionAsync.mockResolvedValue(position(NaN, 1));
    getLastKnownPositionAsync.mockResolvedValue(position(1, 181));
    await expect(startGpsRead().promise).resolves.toBeNull();
    expect(getLastKnownPositionAsync).toHaveBeenCalledTimes(1);
  });

  it("gives null when last-known throws", async () => {
    getCurrentPositionAsync.mockRejectedValue(new Error("x"));
    getLastKnownPositionAsync.mockRejectedValue(new Error("y"));
    await expect(startGpsRead().promise).resolves.toBeNull();
  });

  it("gives null when the permission call throws", async () => {
    getForegroundPermissionsAsync.mockRejectedValueOnce(new Error("boom"));
    await expect(startGpsRead().promise).resolves.toBeNull();
  });

  it("waits no longer than the timeout plus the last-known call", async () => {
    getCurrentPositionAsync.mockReturnValue(new Promise(() => undefined));
    getLastKnownPositionAsync.mockResolvedValue(null);
    let settled = false;
    const read = startGpsRead();
    void read.promise.then(() => (settled = true));
    await jest.advanceTimersByTimeAsync(GPS_TIMEOUT_MS - 1);
    expect(settled).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
  });

  it("clears the timer when cancelled and skips the fallback", async () => {
    getCurrentPositionAsync.mockReturnValue(new Promise(() => undefined));
    const read = startGpsRead();
    await jest.advanceTimersByTimeAsync(10);
    expect(jest.getTimerCount()).toBe(1);
    read.cancel();
    await expect(read.promise).resolves.toBeNull();
    expect(jest.getTimerCount()).toBe(0);
    expect(getLastKnownPositionAsync).not.toHaveBeenCalled();
  });
});

describe("requestLocationPermissionIfUndetermined", () => {
  beforeEach(resetLocationMock);

  it("asks only when the status is undetermined", async () => {
    setLocationStatus("undetermined");
    await requestLocationPermissionIfUndetermined();
    expect(requestForegroundPermissionsAsync).toHaveBeenCalledTimes(1);
  });

  it.each(["granted", "denied"] as const)("does not ask when %s", async (s) => {
    setLocationStatus(s);
    await requestLocationPermissionIfUndetermined();
    expect(requestForegroundPermissionsAsync).not.toHaveBeenCalled();
  });

  it("never throws and never asks for background location", async () => {
    setLocationStatus("undetermined");
    requestForegroundPermissionsAsync.mockRejectedValueOnce(new Error("no"));
    await expect(
      requestLocationPermissionIfUndetermined(),
    ).resolves.toBeUndefined();
    expect(requestBackgroundPermissionsAsync).not.toHaveBeenCalled();
  });
});
